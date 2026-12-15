/** Manage profiles and enqueue resume verification. Only the job owner may poll its status. */
import type { StudentProfile } from '@prisma/client';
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

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ success: false, message });
}

const studentFields = {
  id: true, firstName: true, lastName: true, college: true, cgpa: true,
  experienceYears: true, resumeUrl: true, parsedSkills: true,
} as const;
const recruiterFields = { id: true, companyName: true, designation: true } as const;

export async function getProfile(req: Request, res: Response) {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  try {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId: req.user.userId },
      select: studentFields,
    });
    if (!profile) return fail(res, 404, 'Student profile not found. Please complete your profile setup.');
    res.json({ success: true, data: { ...profile, resumeUrl: signCloudinaryResumeDeliveryUrl(profile.resumeUrl) } });
  } catch (error) {
    console.error('[getProfile]', error);
    fail(res, 500, 'Failed to retrieve profile.');
  }
}

export async function updateProfile(req: Request, res: Response) {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  const { firstName, lastName, college, cgpa, experienceYears } = req.body ?? {};
  const changes: Partial<Pick<StudentProfile, 'firstName' | 'lastName' | 'college' | 'cgpa' | 'experienceYears'>> = {};

  // Omitted fields keep their current values. Only new profiles receive defaults.
  if (cgpa !== undefined) {
    const score = Number.parseFloat(String(cgpa));
    if (!Number.isFinite(score) || score < 0 || score > 10) {
      return fail(res, 400, 'CGPA must be a valid number between 0.0 and 10.0.');
    }
    changes.cgpa = score;
  }
  if (experienceYears !== undefined) {
    const years = Number.parseFloat(String(experienceYears));
    if (!Number.isFinite(years) || years < 0) {
      return fail(res, 400, 'Experience years must be a valid positive number.');
    }
    changes.experienceYears = years;
  }

  try {
    if (firstName !== undefined) changes.firstName = firstName.trim();
    if (lastName !== undefined) changes.lastName = lastName.trim();
    if (college !== undefined) changes.college = college.trim();
    const profile = await prisma.studentProfile.upsert({
      where: { userId },
      update: changes,
      create: {
        userId, firstName: '', lastName: '', college: 'Unknown College',
        cgpa: 0, experienceYears: 0, parsedSkills: [], ...changes,
      },
      select: studentFields,
    });
    res.json({
      success: true,
      message: 'Profile updated successfully.',
      data: { ...profile, resumeUrl: signCloudinaryResumeDeliveryUrl(profile.resumeUrl) },
    });
  } catch (error) {
    console.error('[updateProfile]', error);
    fail(res, 500, 'Failed to update profile.');
  }
}

export const getRecruiterProfile = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  try {
    const profile = await prisma.recruiterProfile.findUnique({
      where: { userId },
      select: recruiterFields,
    });
    if (!profile) {
      return fail(res, 404, 'Recruiter profile not found.');
    }
    res.json({ success: true, data: profile });
  } catch (error) {
    console.error('[Student Controller] Error in getRecruiterProfile:', error);
    fail(res, 500, 'Failed to retrieve recruiter profile.');
  }
};

export const updateRecruiterProfile = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  const { companyName, designation } = req.body ?? {};
  try {
    const result = await prisma.recruiterProfile.updateMany({
      where: { userId },
      data: {
        ...(companyName !== undefined && { companyName: companyName.trim() }),
        ...(designation !== undefined && { designation: designation.trim() }),
      },
    });
    if (result.count === 0) {
      return fail(res, 404, 'Recruiter profile not found.');
    }
    const updated = await prisma.recruiterProfile.findUnique({
      where: { userId },
      select: recruiterFields,
    });
    res.json({
      success: true,
      message: 'Profile updated successfully.',
      data: updated,
    });
  } catch (error) {
    console.error('[Student Controller] Error in updateRecruiterProfile:', error);
    fail(res, 500, 'Failed to update recruiter profile.');
  }
};

export const getResumeUploadSignature = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  const apiKey = process.env['CLOUDINARY_API_KEY']?.trim() ?? '';
  const apiSecret = process.env['CLOUDINARY_API_SECRET']?.trim() ?? '';
  if (!cloudName || !apiKey || !apiSecret) {
    return fail(res, 500, 'Cloudinary storage credentials are not configured on the server.');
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
    res.json({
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
    fail(res, 500, 'Failed to generate upload signature.');
  }
};

export interface ResumeStatusDeps {
  queue?: Pick<Queue, 'getJob'>;
}

export async function handleGetResumeStatus(
  req: Request,
  res: Response,
  deps?: ResumeStatusDeps,
): Promise<void> {
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const rawJobId = req.params['jobId'];
  const jobId = (Array.isArray(rawJobId) ? rawJobId[0] : rawJobId)?.trim();
  if (!jobId) {
    return fail(res, 400, 'jobId parameter is required.');
  }
  const queue = deps?.queue ?? resumeQueue;
  try {
    const job = await queue.getJob(jobId);
    if (!job || job.data?.userId !== req.user.userId) {
      return fail(res, 404, 'Resume processing job not found.');
    }
    const state = await job.getState();
    res.json({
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
    fail(res, 503, 'Unable to query job queue status right now.');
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
  if (!req.user) return fail(res, 401, 'Unauthorized. Please log in.');
  const { userId } = req.user;
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  const queue = deps?.queue ?? resumeQueue;
  let expectedPublicId: string;
  let deterministicJobId: string;
  let uploadTokenValidationMs = 0;

  // Only the legacy multipart path needs to upload bytes from the API.
  if (req.file) {
    try {
      const uploaded = await uploadPdfBufferToCloudinary(req.file.buffer, userId);
      expectedPublicId = uploaded.publicId;
      deterministicJobId = deriveDeterministicResumeJobId(randomBytes(16).toString('hex'));
    } catch (uploadErr) {
      console.error('[Student Controller] Multipart Cloudinary stream failed:', uploadErr);
      return fail(res, 502, 'Failed to store PDF on Cloudinary. Please try again.');
    }
  } else {
    const body = req.body ?? {};
    if (!cloudName) {
      return fail(res, 500, 'Cloudinary storage is not configured on the server.');
    }
    const verifyStart = performance.now();
    const verification = verifySignedUploadRequest({
      uploadToken: body['uploadToken'],
      rawPublicId: body['publicId'],
      rawUrl: body['resumeUrl'],
      userId,
      cloudName,
    });
    uploadTokenValidationMs = performance.now() - verifyStart;
    if (!verification.ok) {
      return fail(res, verification.status, verification.message);
    }
    expectedPublicId = verification.expectedPublicId;
    deterministicJobId = verification.jobId;
  }

  // Keep metadata inspection, file downloads and Gemini calls in the worker.
  try {
    const enqueueStart = performance.now();
    const job = await queue.add(
      'parse-resume',
      { expectedPublicId, userId },
      {
        ...RESUME_JOB_DEFAULT_OPTIONS,
        jobId: deterministicJobId,
      },
    );
    const bullmqEnqueueMs = performance.now() - enqueueStart;
    const resolvedJobId = job.id ?? deterministicJobId;
    const stateStart = performance.now();
    const status = await queue.getJobState(resolvedJobId);
    const bullmqJobStateMs = performance.now() - stateStart;
    deps?.onTiming?.({
      uploadTokenValidationMs: Number(uploadTokenValidationMs.toFixed(3)),
      bullmqEnqueueMs: Number(bullmqEnqueueMs.toFixed(3)),
      bullmqJobStateMs: Number(bullmqJobStateMs.toFixed(3)),
      totalHandlerMs: Number((performance.now() - handlerStart).toFixed(3)),
    });
    // The browser uses this ID to ask about this exact upload while the worker processes it.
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
    fail(res, 503, 'Background parsing queue is temporarily unavailable. Please retry shortly.');
  }
}

export const uploadResume = async (req: Request, res: Response): Promise<void> =>
  handleUploadResume(req, res);
