/**
 * ============================================================================
 * STUDENT & RECRUITER PROFILE CONTROLLER (student.controller.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Manages user profile data for both Students and Recruiters.
 * - Handles Student profile retrieval and updates (name, college, CGPA, experience).
 * - Handles Recruiter profile retrieval and updates (company name, designation).
 * - Orchestrates the async Resume Upload pipeline:
 *   1. `GET /api/student/resume-signature`: Issues a short-lived Cloudinary signature + HMAC-SHA256 `uploadToken`.
 *   2. Browser uploads the PDF directly to Cloudinary CDN (no Express memory bottleneck).
 *   3. `POST /api/student/resume`: Verifies `uploadToken`, user ownership, and `publicId` parity
 *      (or streams multipart fallback buffer to Cloudinary), derives a deterministic BullMQ `jobId`,
 *      and returns HTTP 202 Accepted immediately without waiting for heavy PDF parsing or Gemini AI.
 *   4. `GET /api/student/resume-status/:jobId`: Returns owner-scoped BullMQ job progress/state.
 * 
 * SECURITY & DATA ISOLATION:
 * - All queries and upload intents strictly bind `req.user.userId` from the verified JWT.
 * - Stored `resumeUrl` values are signed via `signCloudinaryResumeDeliveryUrl` on read so browsers
 *   can open PDFs even when Cloudinary blocks unsigned `.pdf` edge CDN delivery (`HTTP 401` ACL).
 * - A user can NEVER view another user's profile or poll another user's resume job.
 * 
 * CONNECTS TO:
 * - Prisma Client (`../config/prismaClient.js`): PostgreSQL ORM for DB read/write
 * - BullMQ Queue (`../config/bullmq.js`): Enqueues deterministic 'parse-resume' jobs
 * - Security Service (`../services/resumeUploadSecurity.service.js`): HMAC upload tokens & URL signing
 * - Resume Parser Worker (`../workers/resumeParser.worker.ts`): Validates PDF bytes, parses via Gemini, and persists URL
 * ============================================================================
 */

import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { v2 as cloudinary } from 'cloudinary';
import type { Queue } from 'bullmq';
import prisma from '../config/prismaClient.js';
import { resumeQueue, RESUME_JOB_DEFAULT_OPTIONS } from '../config/bullmq.js';
import { uploadPdfBufferToCloudinary } from '../middlewares/upload.middleware.js';
import {
  RESUME_FOLDER,
  deriveDeterministicResumeJobId,
  issueSignedUploadIntent,
  signCloudinaryResumeDeliveryUrl,
  verifySignedUploadRequest,
} from '../services/resumeUploadSecurity.service.js';

/**
 * Interface for expected request body when updating a Student profile.
 */
interface UpdateStudentProfileBody {
  firstName?: string;
  lastName?: string;
  college?: string;
  cgpa?: number | string;
  experienceYears?: number | string;
}

/**
 * Interface for expected request body when updating a Recruiter profile.
 */
interface UpdateRecruiterProfileBody {
  companyName?: string;
  designation?: string;
}

// ============================================================================
// 1. STUDENT PROFILE CONTROLLERS
// ============================================================================

/**
 * GET /api/student/profile
 * Retrieves the full profile of the currently logged-in student.
 * 
 * HOW IT WORKS:
 * 1. Reads `req.user.userId` from the verified JWT token.
 * 2. Queries PostgreSQL via Prisma `findUnique` on the StudentProfile table.
 * 3. Returns the profile fields including parsed AI skills and resume URL.
 */
export const getProfile = async (req: Request, res: Response): Promise<void> => {
  // Defensive guard: Ensure user context exists from verifyToken middleware
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;

  try {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId }, // Scoped strictly to the logged-in user
      select: {
        id:              true,
        firstName:       true,
        lastName:        true,
        college:         true,
        cgpa:            true,
        experienceYears: true,
        resumeUrl:       true,
        parsedSkills:    true,
      },
    });

    if (!profile) {
      // 404 indicates the account exists in Users table, but StudentProfile hasn't been set up yet
      res.status(404).json({
        success: false,
        message: 'Student profile not found. Please complete your profile setup.',
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: {
        ...profile,
        resumeUrl: signCloudinaryResumeDeliveryUrl(profile.resumeUrl),
      },
    });
  } catch (error) {
    console.error('[Student Controller] Error in getProfile:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve profile.' });
  }
};

/**
 * PUT /api/student/profile
 * Updates or creates (upserts) the student's profile information.
 * 
 * HOW IT WORKS:
 * 1. Reads update fields from request body: firstName, lastName, college, cgpa, experienceYears.
 * 2. Validates numerical inputs (CGPA must be between 0.0 and 10.0).
 * 3. Performs a Prisma `upsert`:
 *    - If profile exists: updates only the provided fields.
 *    - If profile does not exist: creates a new StudentProfile record.
 * 4. Returns the updated profile to update client state immediately.
 */
export const updateProfile = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const { firstName, lastName, college, cgpa, experienceYears } = req.body as UpdateStudentProfileBody;

  // Validate CGPA range (0.0 to 10.0 standard Indian & international scale)
  const cgpaFloat = cgpa !== undefined ? parseFloat(String(cgpa)) : undefined;
  if (cgpaFloat !== undefined && (isNaN(cgpaFloat) || cgpaFloat < 0 || cgpaFloat > 10)) {
    res.status(400).json({ 
      success: false, 
      message: 'CGPA must be a valid number between 0.0 and 10.0.' 
    });
    return;
  }

  // Parse experience years safely as a float or undefined
  const expFloat = experienceYears !== undefined ? parseFloat(String(experienceYears)) : undefined;
  if (expFloat !== undefined && (isNaN(expFloat) || expFloat < 0)) {
    res.status(400).json({
      success: false,
      message: 'Experience years must be a valid positive number.',
    });
    return;
  }

  try {
    // Upsert guarantees safe idempotent execution (updates if row exists, inserts if not)
    await prisma.studentProfile.upsert({
      where: { userId },
      update: {
        ...(firstName !== undefined && { firstName: firstName.trim() }),
        ...(lastName  !== undefined && { lastName:  lastName.trim()  }),
        ...(college   !== undefined && { college:   college.trim()   }),
        ...(cgpaFloat !== undefined && { cgpa:      cgpaFloat        }),
        ...(expFloat  !== undefined && { experienceYears: expFloat   }),
      },
      create: {
        userId,
        firstName: firstName !== undefined ? firstName.trim() : '',
        lastName:  lastName !== undefined ? lastName.trim() : '',
        college:   college !== undefined ? college.trim() : 'Unknown College',
        cgpa:      cgpaFloat !== undefined ? cgpaFloat : 0,
        experienceYears: expFloat !== undefined ? expFloat : 0,
        parsedSkills: [],
      },
    });

    // Fetch and return the fresh updated record
    const updated = await prisma.studentProfile.findUnique({
      where: { userId },
      select: {
        id:              true,
        firstName:       true,
        lastName:        true,
        college:         true,
        cgpa:            true,
        experienceYears: true,
        resumeUrl:       true,
        parsedSkills:    true,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully.',
      data: updated
        ? { ...updated, resumeUrl: signCloudinaryResumeDeliveryUrl(updated.resumeUrl) }
        : updated,
    });
  } catch (error) {
    console.error('[Student Controller] Error in updateProfile:', error);
    res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
};

/**
 * GET /api/student/resume-signature
 * Issues a short-lived HMAC signature so the browser can stream the PDF
 * directly to Cloudinary without routing binary traffic through Express.
 */
export const getResumeUploadSignature = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  const apiKey = process.env['CLOUDINARY_API_KEY']?.trim() ?? '';
  const apiSecret = process.env['CLOUDINARY_API_SECRET']?.trim() ?? '';

  if (!cloudName || !apiKey || !apiSecret) {
    res.status(500).json({
      success: false,
      message: 'Cloudinary storage credentials are not configured on the server.',
    });
    return;
  }

  const { userId } = req.user;
  try {
    const { timestamp, shortPublicId, expectedPublicId, uploadToken, expiresAt } =
      issueSignedUploadIntent(userId);

    const signature = cloudinary.utils.api_sign_request(
      {
        folder: RESUME_FOLDER,
        public_id: shortPublicId,
        timestamp,
      },
      apiSecret,
    );

    res.status(200).json({
      success: true,
      data: {
        cloudName,
        apiKey,
        timestamp,
        signature,
        folder: RESUME_FOLDER,
        publicId: shortPublicId,
        expectedPublicId,
        uploadToken,
        expiresAt,
        uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/raw/upload`,
      },
    });
  } catch (error) {
    console.error('[Student Controller] Failed to issue upload signature:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to generate upload signature.',
    });
  }
};

/**
 * GET /api/student/resume-status/:jobId
 * Returns the live BullMQ processing state (`waiting`, `active`, `completed`, `failed`)
 * scoped strictly to the authenticated student's job.
 */
export interface ResumeStatusDeps {
  queue?: Pick<Queue, 'getJob'>;
}

export async function handleGetResumeStatus(
  req: Request,
  res: Response,
  deps?: ResumeStatusDeps,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const rawJobId = req.params['jobId'];
  const jobId = Array.isArray(rawJobId) ? (rawJobId[0] ?? '') : (rawJobId ?? '');

  if (!jobId.trim()) {
    res.status(400).json({ success: false, message: 'jobId parameter is required.' });
    return;
  }

  const queue = deps?.queue ?? resumeQueue;
  try {
    const job = await queue.getJob(jobId.trim());
    // Ownership guard: return 404 (not 403) so attackers cannot enumerate whether foreign jobIds exist
    if (!job || (job.data as { userId?: string })?.userId !== req.user.userId) {
      res.status(404).json({ success: false, message: 'Resume processing job not found.' });
      return;
    }

    const state = await job.getState();
    res.status(200).json({
      success: true,
      data: {
        jobId: job.id,
        status: state,
        progress: job.progress,
        ...(state === 'failed' && { failedReason: job.failedReason }),
      },
    });
  } catch (error) {
    console.error('[Student Controller] Error checking resume job status:', error);
    res.status(503).json({
      success: false,
      message: 'Unable to query job queue status right now.',
    });
  }
}

export const getResumeStatus = async (req: Request, res: Response): Promise<void> =>
  handleGetResumeStatus(req, res);

export interface UploadResumeStageTimings {
  uploadTokenValidationMs: number;
  bullmqEnqueueMs: number;
  bullmqJobStateMs: number;
  totalHandlerMs: number;
}

export interface UploadResumeDeps {
  queue?: Pick<Queue, 'add' | 'getJobState'>;
  onTiming?: (timings: UploadResumeStageTimings) => void;
}

export async function handleUploadResume(
  req: Request,
  res: Response,
  deps?: UploadResumeDeps,
): Promise<void> {
  const handlerStart = performance.now();
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  const queue = deps?.queue ?? resumeQueue;

  let expectedPublicId = '';
  let deterministicJobId = '';
  let uploadTokenValidationMs = 0;

  if (req.file) {
    try {
      const uploaded = await uploadPdfBufferToCloudinary(req.file.buffer, userId);
      expectedPublicId = uploaded.publicId;
      deterministicJobId = deriveDeterministicResumeJobId(randomBytes(16).toString('hex'));
    } catch (uploadErr) {
      console.error('[Student Controller] Multipart Cloudinary stream failed:', uploadErr);
      res.status(502).json({
        success: false,
        message: 'Failed to store PDF on Cloudinary. Please try again.',
      });
      return;
    }
  } else {
    const body =
      typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    if (!cloudName) {
      res.status(500).json({
        success: false,
        message: 'Cloudinary storage is not configured on the server.',
      });
      return;
    }

    const tVerify0 = performance.now();
    const verification = verifySignedUploadRequest({
      uploadToken: body['uploadToken'],
      rawPublicId: body['publicId'],
      rawUrl: body['resumeUrl'],
      userId,
      cloudName,
    });
    uploadTokenValidationMs = performance.now() - tVerify0;

    if (!verification.ok) {
      res.status(verification.status).json({
        success: false,
        message: verification.message,
      });
      return;
    }

    expectedPublicId = verification.expectedPublicId;
    deterministicJobId = verification.jobId;
  }

  try {
    // Deterministic jobId collapses concurrent retries carrying the same token into one BullMQ job
    const tEnqueue0 = performance.now();
    const job = await queue.add(
      'parse-resume',
      { expectedPublicId, userId },
      {
        ...RESUME_JOB_DEFAULT_OPTIONS,
        jobId: deterministicJobId,
      },
    );
    const bullmqEnqueueMs = performance.now() - tEnqueue0;

    const resolvedJobId = job.id ?? deterministicJobId;
    const tState0 = performance.now();
    const status = await queue.getJobState(resolvedJobId);
    const bullmqJobStateMs = performance.now() - tState0;

    deps?.onTiming?.({
      uploadTokenValidationMs: Number(uploadTokenValidationMs.toFixed(3)),
      bullmqEnqueueMs: Number(bullmqEnqueueMs.toFixed(3)),
      bullmqJobStateMs: Number(bullmqJobStateMs.toFixed(3)),
      totalHandlerMs: Number((performance.now() - handlerStart).toFixed(3)),
    });

    console.log(`[BullMQ] Accepted resume job #${resolvedJobId} (state=${status}) for user ${userId}`);

    res.status(202).json({
      success: true,
      message: 'Resume queued for verification and AI analysis.',
      data: {
        jobId: resolvedJobId,
        status,
      },
    });
  } catch (queueErr) {
    console.error('[Student Controller] Failed to enqueue resume parsing job:', queueErr);
    res.status(503).json({
      success: false,
      message: 'Background parsing queue is temporarily unavailable. Please retry shortly.',
    });
  }
}

export const uploadResume = async (req: Request, res: Response): Promise<void> =>
  handleUploadResume(req, res);

// ============================================================================
// 2. RECRUITER PROFILE CONTROLLERS
// ============================================================================

/**
 * GET /api/student/recruiter-profile
 * Retrieves the profile of the currently logged-in recruiter (company, designation).
 */
export const getRecruiterProfile = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;

  try {
    const profile = await prisma.recruiterProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        companyName: true,
        designation: true,
      },
    });

    if (!profile) {
      res.status(404).json({ success: false, message: 'Recruiter profile not found.' });
      return;
    }

    res.status(200).json({ success: true, data: profile });
  } catch (error) {
    console.error('[Student Controller] Error in getRecruiterProfile:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve recruiter profile.' });
  }
};

/**
 * PUT /api/student/recruiter-profile
 * Updates the organizational details (company name, designation) for the recruiter.
 */
export const updateRecruiterProfile = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthorized. Please log in.' });
    return;
  }

  const { userId } = req.user;
  const { companyName, designation } = req.body as UpdateRecruiterProfileBody;

  try {
    const result = await prisma.recruiterProfile.updateMany({
      where: { userId },
      data: {
        ...(companyName !== undefined && { companyName: companyName.trim() }),
        ...(designation !== undefined && { designation: designation.trim() }),
      },
    });

    if (result.count === 0) {
      res.status(404).json({ success: false, message: 'Recruiter profile not found.' });
      return;
    }

    const updated = await prisma.recruiterProfile.findUnique({
      where: { userId },
      select: { id: true, companyName: true, designation: true },
    });

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully.',
      data: updated,
    });
  } catch (error) {
    console.error('[Student Controller] Error in updateRecruiterProfile:', error);
    res.status(500).json({ success: false, message: 'Failed to update recruiter profile.' });
  }
};
