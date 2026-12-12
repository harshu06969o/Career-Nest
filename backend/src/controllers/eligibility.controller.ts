/**
 * ============================================================================
 * ELIGIBILITY & MATCHING CONTROLLER (eligibility.controller.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Manages candidate-to-job algorithmic compatibility and application submissions.
 * - `checkAndApply`:
 *   1. Verifies student profile & uploaded resume exist sequentially (keeps DB pooler demand lean under bursts).
 *   2. Evaluates the candidate against job requirements using our local `O(S)` deterministic matcher.
 *   3. Enforces an eligibility gate (`APPLY_THRESHOLD = 50%`). Candidates below 50%
 *      cannot apply (saving recruiter time from unqualified applicants).
 *   4. Persists the application in PostgreSQL. Handles duplicate attempts via
 *      the unique database compound index `(studentId, jobId)` with HTTP 409 Conflict,
 *      and returns HTTP 503 with Retry-After on transient DB pool saturation (`P1001`/`P2024`).
 *   5. Invalidates the Redis `jobs:all` cache to update platform applicant counts.
 *   6. Dispatches dual-channel alerts:
 *      * Transactional confirmation email via Nodemailer (fire-and-forget).
 *      * In-app notification + real-time WebSocket alert (`recruiter:new_applicant`) to recruiter.
 * - `getStudentMatches`:
 *   1. Retrieves all active jobs (from gzip Redis cache or PostgreSQL).
 *   2. Pre-normalizes the student's skills once via `prepareStudentMatcher` and scores all jobs in memory.
 *   3. Enriches each job with application status (`hasApplied`, `applicationStatus`, `conversationId`).
 *   4. Sorts by algorithmic match score descending and returns the top 20 jobs.
 * 
 * ZERO-TOKEN EFFICIENCY:
 * - Matching runs entirely in server memory without invoking external AI APIs.
 * - Pre-prepared scoring evaluates 10,000 candidate-job pairs in ~2–4 milliseconds locally!
 * 
 * CONNECTS TO:
 * - Prisma Client (`../config/prismaClient.js`): Database queries & uniqueness enforcement
 * - Redis Client (`../config/redisClient.js`): In-memory cache
 * - Matcher Service (`../services/matcher.service.js`): Weighted scoring algorithm
 * - Notification Service (`../services/notification.service.js`): Transactional SMTP emails
 * - Socket Server (`../config/socketServer.js`): Instant recruiter notification
 * ============================================================================
 */

import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import {
  getActiveJobsWithCache,
  invalidateJobCaches,
  type CachedJobRecord,
} from '../services/jobCache.service.js';
import {
  calculateMatchScore,
  calculateMatchScoreFromPrepared,
  prepareStudentMatcher,
  APPLY_THRESHOLD,
  type StudentMatchInput,
  type JobMatchInput,
} from '../services/matcher.service.js';
import { sendApplicationConfirmation } from '../services/notification.service.js';
import { emitToUser } from '../config/socketServer.js';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

/**
 * Shape of a job ranked and enriched with candidate application status.
 */
interface RankedJob {
  matchScore: number;
  hasApplied: boolean;
  applicationStatus: string | null;
  conversationId: string | null;
  job: CachedJobRecord;
}

// ============================================================================
// HELPER UTILITIES
// ============================================================================

/**
 * Safely extracts a single string parameter from Express req.params.
 */
function resolveParam(param: string | string[] | undefined): string | undefined {
  if (Array.isArray(param)) return param[0];
  return param;
}

// ============================================================================
// 1. ELIGIBILITY EVALUATION & APPLICATION SUBMISSION
// ============================================================================

/**
 * POST /api/eligibility/apply/:jobId
 * Evaluates candidate qualifications and records their job application.
 * 
 * MULTI-STAGE PIPELINE:
 * 1. Preflight Validation:
 *    - Ensure student profile exists and has an uploaded resume.
 *    - Ensure target job exists and is currently active.
 *    - Guard against recruiter applying to their own job.
 * 2. Algorithmic Match Scoring:
 *    - Evaluates skills overlap, CGPA, and experience using `calculateMatchScore`.
 * 3. Threshold Guard:
 *    - Checks if `matchScore >= APPLY_THRESHOLD` (50%).
 *    - If below, rejects with HTTP 400 Bad Request and explains missing criteria.
 * 4. Idempotent Database Record:
 *    - Inserts `Application` record with status `PENDING`.
 *    - Catches Prisma `P2002` error if student already applied and returns HTTP 409 Conflict.
 * 5. Cache Invalidation:
 *    - Evicts `jobs:all` so recruiter dashboards immediately reflect the updated applicant count.
 * 6. Dual-Channel Alerts:
 *    - Sends transactional confirmation email via Nodemailer (non-blocking).
 *    - Emits real-time WebSocket events (`recruiter:new_applicant` & `notification:new`) to recruiter.
 */
export const checkAndApply = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const jobId = resolveParam(req.params['jobId']);

  if (!jobId?.trim()) {
    res.status(400).json({ success: false, message: 'jobId URL parameter is required.' });
    return;
  }

  try {
    // Step 1: Fetch student profile sequentially before job lookup to keep burst pooler usage lean
    const studentProfile = await prisma.studentProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        college: true,
        parsedSkills: true,
        cgpa: true,
        experienceYears: true,
        resumeUrl: true,
        user: { select: { email: true } }, // Included for confirmation email
      },
    });

    if (!studentProfile) {
      res.status(404).json({
        success: false,
        message: 'Student profile not found. Please complete your profile before applying.',
      });
      return;
    }

    if (!studentProfile.resumeUrl) {
      res.status(400).json({
        success: false,
        message: 'Please upload your resume before applying to jobs.',
      });
      return;
    }

    // Step 2: Fetch target job details
    const job = await prisma.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        title: true,
        requiredSkills: true,
        minCgpa: true,
        minExperience: true,
        isActive: true,
        recruiterId: true,
      },
    });

    if (!job) {
      res.status(404).json({ success: false, message: 'Job posting not found.' });
      return;
    }

    if (!job.isActive) {
      res.status(410).json({ success: false, message: 'This job posting is no longer active.' });
      return;
    }

    // Guard: Prevent self-application
    if (job.recruiterId === userId) {
      res.status(400).json({ success: false, message: 'You cannot apply to your own job posting.' });
      return;
    }

    // Step 3: Calculate algorithmic match score (zero-token in-memory calculation)
    const studentInput: StudentMatchInput = {
      parsedSkills: studentProfile.parsedSkills,
      cgpa: studentProfile.cgpa,
      experienceYears: studentProfile.experienceYears,
    };

    const jobInput: JobMatchInput = {
      requiredSkills: job.requiredSkills,
      minCgpa: job.minCgpa,
      minExperience: job.minExperience,
    };

    const matchScore = calculateMatchScore(studentInput, jobInput);

    console.log(
      `[Matcher] Candidate ${userId} -> Job ${jobId}: ${matchScore}% (Threshold: ${APPLY_THRESHOLD}%)`
    );

    // Step 4: Minimum qualification threshold check
    if (matchScore < APPLY_THRESHOLD) {
      res.status(400).json({
        success: false,
        message: `Not eligible: your match score of ${matchScore}% is below the minimum threshold of ${APPLY_THRESHOLD}% for this role.`,
        data: {
          matchScore,
          threshold: APPLY_THRESHOLD,
          requiredSkills: job.requiredSkills,
          yourSkills: studentProfile.parsedSkills,
        },
      });
      return;
    }

    // Step 5: Persist application in PostgreSQL
    let application: Awaited<ReturnType<typeof prisma.application.create>>;
    try {
      application = await prisma.application.create({
        data: {
          studentId: studentProfile.id,
          jobId,
          matchScore: matchScore,
          status: 'PENDING',
        },
      });
    } catch (createErr: unknown) {
      // Prisma error code P2002 represents unique constraint violation: @@unique([studentId, jobId])
      const isUniqueViolation =
        typeof createErr === 'object' &&
        createErr !== null &&
        'code' in createErr &&
        (createErr as { code: string }).code === 'P2002';

      if (isUniqueViolation) {
        res.status(409).json({
          success: false,
          message: 'You have already applied to this job.',
        });
        return;
      }
      throw createErr;
    }

    // Step 6: Synchronously evict cached jobs list to update applicant count badge cleanly
    await invalidateJobCaches();

    // Step 7: Send confirmation email (fire-and-forget: does not block HTTP response)
    void sendApplicationConfirmation(
      studentProfile.user.email,
      job.title,
      matchScore
    );

    // Step 8: Send in-app notification & real-time WebSocket alert to the recruiter
    void (async () => {
      try {
        const studentName = `${studentProfile.firstName} ${studentProfile.lastName}`.trim() || studentProfile.user.email;
        
        const notif = await prisma.notification.create({
          data: {
            userId: job.recruiterId,
            type: 'NEW_APPLICATION_RECEIVED',
            title: 'New Candidate Applied',
            message: `${studentName} applied to "${job.title}" with a ${matchScore}% match score.`,
            linkUrl: `/recruiter/dashboard?jobId=${job.id}`,
          },
        });

        // Broadcast to recruiter's private WebSocket room
        emitToUser(job.recruiterId, 'recruiter:new_applicant', {
          jobId: job.id,
          jobTitle: job.title,
          studentId: studentProfile.id,
          studentName,
          matchScore,
          appliedAt: application.appliedAt,
        });
        emitToUser(job.recruiterId, 'notification:new', notif);
      } catch (notifErr) {
        console.error('[checkAndApply] Recruiter notification delivery failed (non-fatal):', notifErr);
      }
    })();

    res.status(201).json({
      success: true,
      message: `Application submitted successfully! Your match score is ${matchScore}%.`,
      data: {
        applicationId: application.id,
        jobId,
        matchScore,
        status: application.status,
        appliedAt: application.appliedAt,
      },
    });
  } catch (error) {
    const prismaCode =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';

    if (prismaCode === 'P2024' || prismaCode === 'P1008' || prismaCode === 'P1001' || prismaCode === 'P1002') {
      console.warn('[checkAndApply] Transient database connection/pool timeout:', prismaCode);
      res.setHeader('Retry-After', '1');
      res.status(503).json({
        success: false,
        message: 'Database is temporarily busy. Please retry your application in a moment.',
      });
      return;
    }

    console.error('[checkAndApply] Error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'An error occurred while processing your application.' 
    });
  }
};

// ============================================================================
// 2. BULK STUDENT JOB MATCHING & RANKING
// ============================================================================

/**
 * GET /api/eligibility/matches
 * Evaluates the authenticated student against every active job listing in the system.
 * 
 * EXECUTION FLOW:
 * 1. Fetch student's profile (skills, CGPA, experience).
 * 2. Fetch all existing applications for this student to tag jobs with `hasApplied: true/false`.
 * 3. Retrieve all active jobs (using Cache-Aside via Redis).
 * 4. Run `calculateMatchScore` on each job in memory.
 * 5. Sort matches descending by score and return the top 20 candidates.
 */
export const getStudentMatches = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;

  try {
    // Step 1: Fetch student profile
    const studentProfile = await prisma.studentProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        parsedSkills: true,
        cgpa: true,
        experienceYears: true,
      },
    });

    if (!studentProfile) {
      res.status(404).json({
        success: false,
        message: 'Student profile not found. Please complete your profile to view job matches.',
      });
      return;
    }

    // Step 2: Fetch student's existing applications in a single query
    // Map facilitates fast O(1) status lookup when iterating over jobs
    const applicationByJobId = new Map<string, { status: string; conversationId: string | null }>();
    try {
      const existingApplications = await prisma.application.findMany({
        where: { studentId: studentProfile.id },
        select: {
          jobId: true,
          status: true,
          conversation: { select: { id: true } },
        },
      });

      for (const app of existingApplications) {
        applicationByJobId.set(app.jobId, {
          status: app.status,
          conversationId: app.conversation?.id ?? null,
        });
      }
    } catch (appError) {
      console.error('[getStudentMatches] Failed to fetch existing applications:', appError);
    }

    // Step 3: Load active jobs from shared cache or database
    let jobs: CachedJobRecord[];
    try {
      const result = await getActiveJobsWithCache();
      jobs = result.jobs;
    } catch (dbError) {
      console.error('[getStudentMatches] Job fetch failed:', dbError);
      res.status(500).json({ success: false, message: 'Failed to load job listings.' });
      return;
    }

    if (jobs.length === 0) {
      res.status(200).json({
        success: true,
        message: 'No active job listings available at the moment.',
        data: [],
      });
      return;
    }

    // Step 4: Score and rank each job (pre-normalize student skills once)
    const preparedStudent = prepareStudentMatcher({
      parsedSkills: studentProfile.parsedSkills,
      cgpa: studentProfile.cgpa,
      experienceYears: studentProfile.experienceYears,
    });

    const ranked: RankedJob[] = jobs
      .map((job) => {
        const jobInput: JobMatchInput = {
          requiredSkills: job.requiredSkills,
          minCgpa: job.minCgpa,
          minExperience: job.minExperience,
        };
        const appInfo = applicationByJobId.get(job.id);
        return {
          matchScore: calculateMatchScoreFromPrepared(preparedStudent, jobInput),
          hasApplied: !!appInfo,
          applicationStatus: appInfo?.status ?? null,
          conversationId: appInfo?.conversationId ?? null,
          job,
        };
      })
      .sort((a, b) => b.matchScore - a.matchScore) // Highest match score first
      .slice(0, 20); // Limit to top 20 for optimal frontend rendering speed

    res.status(200).json({
      success: true,
      totalJobsEvaluated: jobs.length,
      data: ranked,
    });
  } catch (error) {
    console.error('[getStudentMatches] Error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'An error occurred while calculating job matches.' 
    });
  }
};
