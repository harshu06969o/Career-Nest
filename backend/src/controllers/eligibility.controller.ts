/** Rank active jobs for a student and check eligibility again when they apply. */
import type { Job, StudentProfile } from '@prisma/client';
import type { Request, Response } from 'express';
import prisma from '../config/prismaClient.js';
import { emitToUser } from '../config/socketServer.js';
import { getActiveJobsWithCache, invalidateJobCaches } from '../services/jobCache.service.js';
import {
  APPLY_THRESHOLD,
  calculateMatchScore,
  calculateMatchScoreFromPrepared,
  prepareStudentMatcher,
} from '../services/matcher.service.js';
import { sendApplicationConfirmation } from '../services/notification.service.js';

const matchFields = { id: true, parsedSkills: true, cgpa: true, experienceYears: true } as const;

export async function checkAndApply(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  const { userId } = req.user;
  const param = req.params['jobId'];
  const jobId = Array.isArray(param) ? param[0] : param;
  if (!jobId?.trim()) {
    return res.status(400).json({ success: false, message: 'jobId URL parameter is required.' });
  }

  try {
    const student = await prisma.studentProfile.findUnique({
      where: { userId },
      select: {
        ...matchFields,
        firstName: true,
        lastName: true,
        resumeUrl: true,
        user: { select: { email: true } },
      },
    });
    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student profile not found. Please complete your profile before applying.',
      });
    }
    if (!student.resumeUrl) {
      return res.status(400).json({ success: false, message: 'Please upload your resume before applying to jobs.' });
    }

    // The cached listing may predate a recruiter edit or closure.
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
    if (!job) return res.status(404).json({ success: false, message: 'Job posting not found.' });
    if (!job.isActive) return res.status(410).json({ success: false, message: 'This job posting is no longer active.' });
    if (job.recruiterId === userId) {
      return res.status(400).json({ success: false, message: 'You cannot apply to your own job posting.' });
    }

    const matchScore = calculateMatchScore(student, job);
    if (matchScore < APPLY_THRESHOLD) {
      return res.status(400).json({
        success: false,
        message: `Not eligible: your match score of ${matchScore}% is below the minimum threshold of ${APPLY_THRESHOLD}% for this role.`,
        data: {
          matchScore,
          threshold: APPLY_THRESHOLD,
          requiredSkills: job.requiredSkills,
          yourSkills: student.parsedSkills,
        },
      });
    }

    // Two clicks can both pass a lookup. PostgreSQL allows only one row for each student and job.
    const application = await prisma.application.create({
      data: { studentId: student.id, jobId, matchScore, status: 'PENDING' },
    });
    await invalidateJobCaches(jobId);

    // Delivery failures must not undo a successful application.
    void sendApplicationConfirmation(student.user.email, job.title, matchScore);
    void notifyRecruiter(job, student, matchScore, application.appliedAt).catch(error => {
      console.error('[checkAndApply] Recruiter notification failed.', error);
    });

    return res.status(201).json({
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
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'P2002') {
      return res.status(409).json({ success: false, message: 'You have already applied to this job.' });
    }
    if (['P2024', 'P1008', 'P1001', 'P1002'].includes(code)) {
      console.warn('[checkAndApply] Database temporarily unavailable.', code);
      res.setHeader('Retry-After', '1');
      return res.status(503).json({
        success: false,
        message: 'Database is temporarily busy. Please retry your application in a moment.',
      });
    }
    console.error('[checkAndApply]', error);
    return res.status(500).json({ success: false, message: 'An error occurred while processing your application.' });
  }
}

async function notifyRecruiter(
  job: Pick<Job, 'id' | 'title' | 'recruiterId'>,
  student: Pick<StudentProfile, 'id' | 'firstName' | 'lastName'> & { user: { email: string } },
  matchScore: number,
  appliedAt: Date,
) {
  const studentName = `${student.firstName} ${student.lastName}`.trim() || student.user.email;
  const notification = await prisma.notification.create({
    data: {
      userId: job.recruiterId,
      type: 'NEW_APPLICATION_RECEIVED',
      title: 'New Candidate Applied',
      message: `${studentName} applied to "${job.title}" with a ${matchScore}% match score.`,
      linkUrl: `/recruiter/dashboard?jobId=${job.id}`,
    },
  });
  emitToUser(job.recruiterId, 'recruiter:new_applicant', {
    jobId: job.id,
    jobTitle: job.title,
    studentId: student.id,
    studentName,
    matchScore,
    appliedAt,
  });
  emitToUser(job.recruiterId, 'notification:new', notification);
}

async function applicationsByJob(studentId: string) {
  const applications = await prisma.application.findMany({
    where: { studentId },
    select: { jobId: true, status: true, conversation: { select: { id: true } } },
  });
  return new Map(applications.map(application => [application.jobId, application]));
}

export async function getStudentMatches(req: Request, res: Response) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
  try {
    const student = await prisma.studentProfile.findUnique({
      where: { userId: req.user.userId },
      select: matchFields,
    });
    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student profile not found. Please complete your profile to view job matches.',
      });
    }

    // A missing application history should not prevent the student from browsing jobs.
    const applications = await applicationsByJob(student.id).catch(error => {
      console.error('[getStudentMatches] Could not load applications.', error);
      return null;
    });

    let feed;
    try {
      feed = await getActiveJobsWithCache();
    } catch (error) {
      console.error('[getStudentMatches] Job fetch failed.', error);
      return res.status(500).json({ success: false, message: 'Failed to load job listings.' });
    }
    if (!feed.jobs.length) {
      return res.json({ success: true, message: 'No active job listings available at the moment.', data: [] });
    }

    // Normalize the student’s skills once and reuse them when comparing each job.
    const prepared = prepareStudentMatcher(student);
    const ranked = feed.jobs.map(job => {
      const application = applications?.get(job.id);
      return {
        matchScore: calculateMatchScoreFromPrepared(prepared, job),
        hasApplied: Boolean(application),
        applicationStatus: application?.status ?? null,
        conversationId: application?.conversation?.id ?? null,
        job,
      };
    });
    ranked.sort((a, b) => b.matchScore - a.matchScore);
    return res.json({ success: true, totalJobsEvaluated: ranked.length, data: ranked.slice(0, 20) });
  } catch (error) {
    console.error('[getStudentMatches]', error);
    return res.status(500).json({ success: false, message: 'An error occurred while calculating job matches.' });
  }
}
