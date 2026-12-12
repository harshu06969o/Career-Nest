/**
 * ============================================================================
 * JOB & APPLICATION CONTROLLER (job.controller.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Handles CRUD operations for job postings (create, list, get recruiter's jobs, delete).
 * - Extracts structured hiring criteria using Gemini AI during job creation.
 * - Manages the Redis Cache-Aside pattern for high-performance job listing.
 * - Handles candidate review: recruiters inspect applicants ranked by algorithmic match score.
 * - Manages application status transitions (PENDING -> SHORTLISTED / REJECTED):
 *   * Automatically creates a 1-on-1 direct chat conversation upon shortlisting.
 *   * Emits instant real-time notifications to the candidate via WebSocket.
 * - Powers Admin Dashboard platform statistics (total students, applications, jobs).
 * 
 * ARCHITECTURAL PATTERNS:
 * 1. Zero-Recurring-Token AI Strategy:
 *    - The AI parses the job description ONCE at creation time.
 *    - Extracted skills, minimum CGPA, and experience are saved to PostgreSQL.
 *    - All future applicant matching runs locally in `O(S)` memory without invoking LLMs.
 * 2. Gzip Cache-Aside Pattern (Redis + Singleflight + Lua Epoch):
 *    - Reads check Redis first (`jobs:all`). Cache hits return prebuilt gzip/JSON buffers directly without re-stringifying.
 *    - Writes invalidate the cached list atomically via Lua/MULTI (`INCR jobs:epoch` + `DEL jobs:all`).
 *    - Safe fallback: If Redis is offline or times out, requests fail open seamlessly to PostgreSQL.
 * 
 * CONNECTS TO:
 * - Prisma Client (`../config/prismaClient.js`): Database queries
 * - Redis Client (`../config/redisClient.js`): Fast in-memory caching
 * - LLM Service (`../services/llm.service.js`): Gemini job description parsing
 * - Socket Server (`../config/socketServer.js`): Instant candidate alerts via `emitToUser`
 * ============================================================================
 */

import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import {
  ACTIVE_JOBS_INCLUDE,
  JOB_CACHE_KEYS,
  JOB_CACHE_TTL,
  getActiveJobsHttpResponse,
  invalidateJobCaches,
  safeRedisGet,
  safeRedisSetex,
} from '../services/jobCache.service.js';
import { signCloudinaryResumeDeliveryUrl } from '../services/resumeUploadSecurity.service.js';
import { parseJobDescription } from '../services/llm.service.js';
import { emitToUser } from '../config/socketServer.js';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

/**
 * Expected shape of request body when creating a new job posting.
 */
interface CreateJobBody {
  title?: string;
  description?: string;
  minCgpa?: number | string;
  minExperience?: number | string;
}

interface UpdateJobBody {
  title?: string;
  description?: string;
  minCgpa?: number | string;
  minExperience?: number | string;
  isActive?: boolean;
}
/**
 * Normalized applicant response returned to the recruiter dashboard.
 */
export interface ApplicantResponse {
  id: string;
  matchScore: number | null;
  status: string;
  appliedAt: Date;
  conversationId: string | null;
  student: {
    id: string;
    firstName: string;
    lastName: string;
    college: string;
    cgpa: number;
    experienceYears: number;
    resumeUrl: string | null;
    parsedSkills: string[];
    user: { email: string };
  };
}

// ============================================================================
// HELPER UTILITIES
// ============================================================================

/**
 * Safely extracts a single string parameter from Express req.params.
 * Express types req.params as `string | string[]` under strict NodeNext module resolution.
 */
function resolveParam(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0] ?? '';
  return param ?? '';
}

// ============================================================================
// 1. JOB POSTING CREATION & LISTING
// ============================================================================

/**
 * POST /api/jobs
 * Creates a new job posting, parses requirements using Gemini AI, and invalidates cache.
 * 
 * EXECUTION FLOW:
 * 1. Validate required fields (`title`, `description`).
 * 2. Send `description` to Google Gemini (`parseJobDescription`) to extract:
 *    - `requiredSkills`: Array of technical skill strings (e.g., ["React", "PostgreSQL"])
 *    - `minCgpa`: Minimum academic score (fallback if recruiter left blank)
 *    - `minExperience`: Minimum years of experience (fallback if recruiter left blank)
 * 3. Save the job to PostgreSQL via Prisma.
 * 4. Prime single-job cache (`job:<id>`) and invalidate the global list cache (`jobs:all`).
 */
export const createJob = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { title, description } = req.body as CreateJobBody;

  // Defensive input validation
  if (!title?.trim() || !description?.trim()) {
    res.status(400).json({
      success: false,
      message: 'Both "title" and "description" fields are required and must not be empty.',
    });
    return;
  }

  // Parse recruiter-provided numbers safely
  const parsedMinCgpa = parseFloat(String(req.body.minCgpa ?? ''));
  const parsedMinExperience = parseFloat(String(req.body.minExperience ?? ''));

  const { userId: recruiterId } = req.user;

  // Step 1: Extract criteria using Gemini AI (runs once per job posting)
  let parsedCriteria: Awaited<ReturnType<typeof parseJobDescription>>;
  try {
    console.log(`[Job Controller] Invoking Gemini AI for job: "${title}"`);
    parsedCriteria = await parseJobDescription(description);
  } catch (error) {
    console.error('[Job Controller] Gemini parsing failed:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to parse job description with AI service. Please try again.',
    });
    return;
  }

  // Step 2: Persist job record in PostgreSQL
  let job: Awaited<ReturnType<typeof prisma.job.create>>;
  try {
    job = await prisma.job.create({
      data: {
        recruiterId,
        title: title.trim(),
        description: description.trim(),
        requiredSkills: parsedCriteria.requiredSkills,
        // If recruiter explicitly provided a valid number, use it; otherwise fallback to AI suggestion
        minCgpa: !isNaN(parsedMinCgpa) ? parsedMinCgpa : parsedCriteria.minCgpa,
        minExperience: !isNaN(parsedMinExperience) ? parsedMinExperience : parsedCriteria.minExperience,
        isActive: true,
      },
    });
  } catch (error) {
    console.error('[Job Controller] Database insert failed:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to save job posting to database.',
    });
    return;
  }

  // Step 3: Cache synchronization (Cache-Aside pattern)
  await invalidateJobCaches(job.id);

  res.status(201).json({
    success: true,
    message: 'Job posted and AI-parsed successfully.',
    data: job,
  });
};

/**
 * GET /api/jobs
 * Retrieves all active job postings with Redis cache acceleration.
 */
export const getAllJobs = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const bypassCache =
    process.env['ALLOW_CACHE_BYPASS'] === 'true' && req.query['nocache'] === 'true';

  try {
    const acceptsGzip = req.acceptsEncodings('gzip') === 'gzip';
    const { bodyBuffer, contentEncoding } = await getActiveJobsHttpResponse({
      bypassCache,
      acceptsGzip,
    });

    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Vary', 'Accept-Encoding');
    if (contentEncoding === 'gzip') {
      res.setHeader('Content-Encoding', 'gzip');
    }
    res.send(bodyBuffer);
  } catch (error) {
    console.error('[Job Controller] Error in getAllJobs:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve job listings.',
    });
  }
};

/**
 * GET /api/jobs/:id
 * Retrieves a single job posting using Redis Cache-Aside (`job:<id>`).
 */
export const getJobById = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const id = resolveParam(req.params['id']).trim();
  if (!id) {
    res.status(400).json({ success: false, message: 'Job ID is required.' });
    return;
  }

  const cacheKey = JOB_CACHE_KEYS.singleJob(id);
  const cached = await safeRedisGet(cacheKey);
  if (cached !== null) {
    try {
      res.status(200).json({
        success: true,
        source: 'cache',
        data: JSON.parse(cached) as unknown,
      });
      return;
    } catch {
      await invalidateJobCaches(id);
    }
  }

  try {
    const job = await prisma.job.findUnique({
      where: { id },
      include: ACTIVE_JOBS_INCLUDE,
    });

    if (!job) {
      res.status(404).json({ success: false, message: 'Job posting not found.' });
      return;
    }

    await safeRedisSetex(cacheKey, JOB_CACHE_TTL.singleJob, JSON.stringify(job));

    res.status(200).json({
      success: true,
      source: 'database',
      data: job,
    });
  } catch (error) {
    console.error('[Job Controller] Error in getJobById:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve job details.',
    });
  }
};

/**
 * PATCH /api/jobs/:id
 * Updates a job posting (title, description, cutoffs, or active status) and evicts Redis caches.
 */
export const updateJob = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const id = resolveParam(req.params['id']).trim();
  if (!id) {
    res.status(400).json({ success: false, message: 'Job ID is required.' });
    return;
  }

  const { userId, role } = req.user;
  const { title, description, minCgpa, minExperience, isActive } = req.body as UpdateJobBody;

  const updateData: Prisma.JobUpdateInput = {};

  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ success: false, message: 'Title must be a non-empty string.' });
      return;
    }
    updateData.title = title.trim();
  }

  let trimmedDescription: string | undefined;
  if (description !== undefined) {
    if (typeof description !== 'string' || !description.trim()) {
      res.status(400).json({ success: false, message: 'Description must be a non-empty string.' });
      return;
    }
    trimmedDescription = description.trim();
    updateData.description = trimmedDescription;
  }

  if (minCgpa !== undefined && String(minCgpa).trim() !== '') {
    const parsedCgpa = parseFloat(String(minCgpa));
    if (isNaN(parsedCgpa) || parsedCgpa < 0 || parsedCgpa > 10) {
      res.status(400).json({ success: false, message: 'minCgpa must be a number between 0 and 10.' });
      return;
    }
    updateData.minCgpa = parsedCgpa;
  }

  if (minExperience !== undefined && String(minExperience).trim() !== '') {
    const parsedExp = parseFloat(String(minExperience));
    if (isNaN(parsedExp) || parsedExp < 0) {
      res.status(400).json({ success: false, message: 'minExperience must be a non-negative number.' });
      return;
    }
    updateData.minExperience = parsedExp;
  }

  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') {
      res.status(400).json({ success: false, message: 'isActive must be a boolean.' });
      return;
    }
    updateData.isActive = isActive;
  }

  if (Object.keys(updateData).length === 0) {
    res.status(400).json({ success: false, message: 'Provide at least one valid field to update.' });
    return;
  }

  try {
    const existing = await prisma.job.findUnique({ where: { id } });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Job not found.' });
      return;
    }

    if (role !== 'ADMIN' && existing.recruiterId !== userId) {
      res.status(403).json({ success: false, message: 'Forbidden. You cannot update this job.' });
      return;
    }

    // Re-extract required skills only if description text actually changed
    if (trimmedDescription !== undefined && trimmedDescription !== existing.description) {
      try {
        const parsedCriteria = await parseJobDescription(trimmedDescription);
        updateData.requiredSkills = parsedCriteria.requiredSkills;
      } catch (aiError) {
        console.error('[Job Controller] Gemini re-parsing failed during job update:', aiError);
        res.status(500).json({
          success: false,
          message: 'Failed to re-parse updated job description with AI service.',
        });
        return;
      }
    }

    const updated = await prisma.job.update({
      where: { id },
      data: updateData,
      include: ACTIVE_JOBS_INCLUDE,
    });

    // Synchronously invalidate cached job feed and single-job entry
    await invalidateJobCaches(id);

    res.status(200).json({
      success: true,
      message: 'Job posting updated successfully.',
      data: updated,
    });
  } catch (error) {
    console.error('[Job Controller] Error in updateJob:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update job posting.',
    });
  }
};

/**
 * GET /api/jobs/my-postings
 * Retrieves all job postings created by the currently authenticated recruiter.
 */
export const getMyJobs = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId: recruiterId } = req.user;

  try {
    const jobs = await prisma.job.findMany({
      where: { recruiterId }, // Strictly scoped to authenticated recruiter
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { applications: true }, // Display candidate count badge on recruiter dashboard
        },
      },
    });

    res.status(200).json({
      success: true,
      source: 'database',
      data: jobs,
    });
  } catch (error) {
    console.error('[Job Controller] Error in getMyJobs:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve your job postings.',
    });
  }
};

/**
 * GET /api/jobs/:jobId/applicants
 * Retrieves a ranked list of student applicants for a specific job posting.
 * 
 * SECURITY:
 * - Only the recruiter who created the job (or an ADMIN) can view applicants.
 * - Candidates are sorted descending by `matchScore` so top matches appear first.
 */
export const getJobApplicants = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId, role } = req.user;
  const jobId = resolveParam(req.params['jobId']);

  if (!jobId.trim()) {
    res.status(400).json({ success: false, message: 'jobId parameter is required.' });
    return;
  }

  try {
    // 1. Verify job exists and requester has permission
    const job = await prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true, title: true, recruiterId: true },
    });

    if (!job) {
      res.status(404).json({ success: false, message: 'Job posting not found.' });
      return;
    }

    if (role !== 'ADMIN' && job.recruiterId !== userId) {
      res.status(403).json({
        success: false,
        message: 'Forbidden. You can only view applicants for your own job postings.',
      });
      return;
    }

    // 2. Fetch candidates sorted by algorithm match score descending
    const applications = await prisma.application.findMany({
      where: { jobId },
      orderBy: { matchScore: 'desc' },
      include: {
        conversation: { select: { id: true } },
        student: {
          select: {
            id:              true,
            firstName:       true,
            lastName:        true,
            college:         true,
            cgpa:            true,
            experienceYears: true,
            resumeUrl:       true,
            parsedSkills:    true,
            user: { select: { email: true } },
          },
        },
      },
    });

    // 3. Map to clean typed response structure
    const mapped: ApplicantResponse[] = applications.map((app) => ({
      id: app.id,
      matchScore: app.matchScore,
      status: app.status,
      appliedAt: app.appliedAt,
      conversationId: app.conversation?.id ?? null,
      student: {
        ...app.student,
        resumeUrl: signCloudinaryResumeDeliveryUrl(app.student.resumeUrl),
      },
    }));

    res.status(200).json({
      success: true,
      jobTitle: job.title,
      totalApplicants: mapped.length,
      data: mapped,
    });
  } catch (error) {
    console.error('[Job Controller] Error in getJobApplicants:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve applicants for this job.',
    });
  }
};

/**
 * DELETE /api/jobs/:id
 * Deletes a job posting and invalidates Redis caches.
 */
export const deleteJob = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const id = resolveParam(req.params['id']);
  const { userId, role } = req.user;

  try {
    const job = await prisma.job.findUnique({ where: { id } });

    if (!job) {
      res.status(404).json({ success: false, message: 'Job not found.' });
      return;
    }

    // Only the job creator or an Admin can delete it
    if (role !== 'ADMIN' && job.recruiterId !== userId) {
      res.status(403).json({ success: false, message: 'Forbidden. You cannot delete this job.' });
      return;
    }

    await prisma.job.delete({ where: { id } });

    // Evict caches
    await invalidateJobCaches(id);

    res.status(200).json({
      success: true,
      message: 'Job successfully deleted.',
    });
  } catch (error) {
    console.error('[Job Controller] Error in deleteJob:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete job.',
    });
  }
};

// ============================================================================
// 2. ADMIN PLATFORM METRICS
// ============================================================================

/**
 * GET /api/jobs/admin-stats
 * Aggregates platform-wide metrics for the Admin Dashboard.
 * Uses `Promise.all` to execute counts in parallel across PostgreSQL tables.
 */
export const getAdminStats = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  try {
    const [totalStudents, totalApplications, activeJobCount] = await Promise.all([
      prisma.studentProfile.count(),
      prisma.application.count(),
      prisma.job.count({ where: { isActive: true } }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        totalStudents,
        totalApplications,
        activeJobCount,
      },
    });
  } catch (error) {
    console.error('[Job Controller] Error in getAdminStats:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to fetch admin statistics.' 
    });
  }
};

// ============================================================================
// 3. APPLICATION STATUS & SHORTLISTING WORKFLOW
// ============================================================================

/**
 * PATCH /api/jobs/applications/:id/status
 * Transitions application status to 'SHORTLISTED' or 'REJECTED'.
 * 
 * SHORTLISTING STATE TRANSITION:
 * 1. Updates `Application.status = 'SHORTLISTED'` in PostgreSQL.
 * 2. Creates/upserts a 1-on-1 `Conversation` record linking Recruiter and Student.
 * 3. Creates an in-app `Notification` record for the candidate.
 * 4. Pushes real-time WebSocket events (`application:status_changed` & `notification:new`)
 *    so the candidate's browser instantly displays a celebration banner and unlocks the chat.
 * 
 * REJECTION STATE TRANSITION:
 * 1. Updates `Application.status = 'REJECTED'`.
 * 2. Creates a courteous notification record.
 * 3. Pushes real-time WebSocket status sync.
 */
export const updateApplicationStatus = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId, role } = req.user;
  const applicationId = resolveParam(req.params['id'] || req.params['applicationId']);
  const { status } = req.body as { status?: string };

  if (!applicationId || !status || !['PENDING', 'SHORTLISTED', 'REJECTED'].includes(status)) {
    res.status(400).json({
      success: false,
      message: 'Valid applicationId and status (PENDING, SHORTLISTED, REJECTED) are required.',
    });
    return;
  }

  try {
    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      include: {
        job: { select: { id: true, title: true, recruiterId: true } },
        student: {
          select: {
            id: true,
            userId: true,
            firstName: true,
            lastName: true,
            user: { select: { email: true } },
          },
        },
        conversation: { select: { id: true } },
      },
    });

    if (!application) {
      res.status(404).json({ success: false, message: 'Application not found.' });
      return;
    }

    // Authorization: Only the job poster or an Admin can modify applicant status
    if (role !== 'ADMIN' && application.job.recruiterId !== userId) {
      res.status(403).json({
        success: false,
        message: 'Forbidden. You do not have permission to manage this application.',
      });
      return;
    }

    // Update status in PostgreSQL
    const updatedApplication = await prisma.application.update({
      where: { id: applicationId },
      data: { status: status as 'PENDING' | 'SHORTLISTED' | 'REJECTED' },
    });

    let conversationId: string | null = application.conversation?.id ?? null;

    if (status === 'SHORTLISTED') {
      // 1. Create or retrieve existing Conversation for 1-on-1 messaging
      const conversation = await prisma.conversation.upsert({
        where: { applicationId: application.id },
        create: {
          applicationId: application.id,
          recruiterId: application.job.recruiterId,
          studentId: application.student.userId,
        },
        update: {},
      });
      conversationId = conversation.id;

      // 2. Create in-app Notification record in DB
      const notif = await prisma.notification.create({
        data: {
          userId: application.student.userId,
          type: 'APPLICATION_SHORTLISTED',
          title: 'You have been Shortlisted!',
          message: `Congratulations! Your application for "${application.job.title}" has been shortlisted. Direct chat with the recruiter is now open.`,
          linkUrl: `/student/dashboard?conversationId=${conversation.id}`,
        },
      });

      // 3. Broadcast instant WebSocket updates to candidate's socket connection
      emitToUser(application.student.userId, 'application:status_changed', {
        applicationId: application.id,
        jobId: application.job.id,
        jobTitle: application.job.title,
        status: 'SHORTLISTED',
        conversationId: conversation.id,
      });
      emitToUser(application.student.userId, 'notification:new', notif);
    } else if (status === 'REJECTED') {
      // 1. Create rejection notification in DB
      const notif = await prisma.notification.create({
        data: {
          userId: application.student.userId,
          type: 'APPLICATION_REJECTED',
          title: 'Application Status Update',
          message: `Your application for "${application.job.title}" has been reviewed. The recruiter has chosen to proceed with other candidates.`,
          linkUrl: '/student/dashboard',
        },
      });

      // 2. Broadcast instant WebSocket status sync
      emitToUser(application.student.userId, 'application:status_changed', {
        applicationId: application.id,
        jobId: application.job.id,
        jobTitle: application.job.title,
        status: 'REJECTED',
      });
      emitToUser(application.student.userId, 'notification:new', notif);
    }

    res.status(200).json({
      success: true,
      message: `Application status updated to ${status}.`,
      data: {
        application: updatedApplication,
        conversationId,
      },
    });
  } catch (error) {
    console.error('[Job Controller] Error in updateApplicationStatus:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to update application status.' 
    });
  }
};
