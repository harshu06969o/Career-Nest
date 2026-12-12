/**
 * @file resumeParser.worker.ts
 * @description BullMQ Background Worker for Asynchronous Resume Verification & AI Parsing.
 *
 * Security & Performance Pipeline:
 * 1. Verifies expected Cloudinary publicId ownership + authoritative resource metadata (`raw`, <= 5 MB).
 * 2. Downloads PDF bytes strictly from pinned `https://res.cloudinary.com/...` URLs
 *    (falling back on HTTP 401/403 PDF ACL blocks to signed `api.cloudinary.com` download URLs)
 *    with `redirect: 'manual'`, 15s timeout, and cumulative 5 MB byte cap.
 * 3. Validates real `%PDF-` signature + `pdf-parse` document integrity BEFORE Gemini runs.
 * 4. Throws `UnrecoverableError` immediately on invalid/disguised/corrupt files (0 retries, 0 Gemini calls).
 * 5. Retries transient network / rate-limit errors (`attempts: 3`, 3s -> 6s exponential backoff).
 * 6. Persists verified canonical `resumeUrl` & extracted skills in PostgreSQL strictly after validation succeeds.
 */

import { Worker, UnrecoverableError, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import dotenv from 'dotenv';
import prisma from '../config/prismaClient.js';
import { RESUME_QUEUE_NAME } from '../config/bullmq.js';
import { extractTextFromPdfBuffer, parseResumeWithLLM } from '../services/llm.service.js';
import {
  PermanentResumeValidationError,
  canonicalizeStudentPublicId,
  downloadValidatedCloudinaryPdf,
  inspectCloudinaryAssetMetadata,
  signCloudinaryResumeDeliveryUrl,
  type CloudinaryMetadataInspector,
  type ResumePdfDownloader,
} from '../services/resumeUploadSecurity.service.js';
import { emitToUser } from '../config/socketServer.js';

dotenv.config();

const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

export interface ResumeParseJobData {
  expectedPublicId: string;
  userId: string;
}

export interface ResumeWorkerStageTimings {
  jobId: string;
  cloudinaryMetadataMs: number;
  fileDownloadMs: number;
  pdfValidationAndExtractionMs: number;
  geminiParseMs: number;
  dbPersistMs: number;
  totalWorkerMs: number;
}

export interface ResumeWorkerOptions {
  /** Optional BullMQ queue name override strictly for isolated integration benchmarks. */
  queueName?: string;
  /** Optional parser override strictly for isolated tests without paid Gemini calls. */
  parseResume?: typeof parseResumeWithLLM;
  /** Optional Cloudinary metadata inspector override strictly for tests. */
  metadataInspector?: CloudinaryMetadataInspector;
  /** Optional downloader override strictly for tests. */
  downloader?: ResumePdfDownloader;
  /** Optional DB upsert override strictly for offline unit tests. */
  persistProfile?: typeof defaultPersistVerifiedResumeProfile;
  /** Optional socket emitter override strictly for unit tests. */
  emitUserEvent?: typeof emitToUser;
  /** Optional stage timing telemetry callback for benchmarking. */
  onStageTiming?: (timings: ResumeWorkerStageTimings) => void;
}

async function defaultPersistVerifiedResumeProfile(params: {
  userId: string;
  resumeUrl: string;
  parsedData: Awaited<ReturnType<typeof parseResumeWithLLM>>;
}) {
  const { userId, resumeUrl, parsedData } = params;
  return prisma.studentProfile.upsert({
    where: { userId },
    update: {
      resumeUrl,
      parsedSkills: parsedData.skills,
      ...(parsedData.experienceYears > 0 && { experienceYears: parsedData.experienceYears }),
      ...(parsedData.cgpa > 0 && { cgpa: parsedData.cgpa }),
      ...(parsedData.college !== '' && { college: parsedData.college }),
    },
    create: {
      userId,
      firstName: '',
      lastName: '',
      college: parsedData.college !== '' ? parsedData.college : 'College not specified',
      resumeUrl,
      parsedSkills: parsedData.skills,
      experienceYears: parsedData.experienceYears,
      cgpa: parsedData.cgpa,
    },
  });
}

/**
 * Worker Consumer: Executes full metadata, download, PDF binary firewall, Gemini extraction,
 * PostgreSQL persistence, and WebSocket completion delivery. Exported for direct unit testing.
 */
export async function processResumeJob(
  job: Pick<Job<ResumeParseJobData>, 'id' | 'data' | 'attemptsMade' | 'updateProgress'>,
  options: ResumeWorkerOptions = {},
): Promise<ResumeWorkerStageTimings> {
  const totalStart = performance.now();
  const { expectedPublicId, userId } = job.data;
  const parseResumeFn = options.parseResume ?? parseResumeWithLLM;
  const persistFn = options.persistProfile ?? defaultPersistVerifiedResumeProfile;
  const emitUserFn = options.emitUserEvent ?? emitToUser;
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';

  if (!cloudName) {
    throw new UnrecoverableError('Server configuration error: CLOUDINARY_CLOUD_NAME is missing.');
  }

  const canonicalId = canonicalizeStudentPublicId(expectedPublicId, userId);
  if (!canonicalId || canonicalId !== expectedPublicId) {
    throw new UnrecoverableError('Unauthorized or malformed resume publicId rejected by worker.');
  }

  console.log(
    `[BullMQ Worker] Starting job ${job.id} (attempt ${job.attemptsMade + 1}) for user: ${userId}`,
  );

  // ── Phase 1: Authoritative Cloudinary Metadata Verification (10% Progress) ──
  await job.updateProgress(10);
  const tMeta0 = performance.now();
  let verifiedMeta;
  try {
    verifiedMeta = await inspectCloudinaryAssetMetadata(
      canonicalId,
      userId,
      cloudName,
      options.metadataInspector,
    );
  } catch (err) {
    if (err instanceof PermanentResumeValidationError) {
      throw new UnrecoverableError(err.message);
    }
    throw err;
  }
  const cloudinaryMetadataMs = performance.now() - tMeta0;

  // ── Phase 2: Hardened Bounded Download From Authoritative Cloudinary URL (25%)
  await job.updateProgress(25);
  const tDl0 = performance.now();
  let pdfBuffer: Buffer;
  try {
    if (verifiedMeta.mockBuffer !== undefined && !options.downloader) {
      pdfBuffer = verifiedMeta.mockBuffer;
    } else {
      pdfBuffer = await downloadValidatedCloudinaryPdf(
        verifiedMeta.secureUrl,
        cloudName,
        options.downloader,
        canonicalId,
      );
    }
  } catch (err) {
    if (err instanceof PermanentResumeValidationError) {
      throw new UnrecoverableError(err.message);
    }
    throw err;
  }
  const fileDownloadMs = performance.now() - tDl0;

  // ── Phase 3: Binary PDF Signature & Parser Validation Before Gemini (45%) ────
  await job.updateProgress(45);
  const tPdf0 = performance.now();
  let rawText: string;
  try {
    rawText = await extractTextFromPdfBuffer(pdfBuffer);
  } catch (err) {
    if (err instanceof PermanentResumeValidationError) {
      throw new UnrecoverableError(err.message);
    }
    throw err;
  }
  const pdfValidationAndExtractionMs = performance.now() - tPdf0;

  if (!rawText || rawText.trim().length < 20) {
    throw new UnrecoverableError(
      'Your resume PDF appears empty or scanned. Please upload a standard text-based PDF.',
    );
  }

  // ── Phase 4: Gemini AI Schema Extraction (65%) — Only Reached for Valid PDFs ─
  await job.updateProgress(65);
  const tGemini0 = performance.now();
  const parsedData = await parseResumeFn(rawText);
  const geminiParseMs = performance.now() - tGemini0;
  console.log(`[BullMQ Worker] Job ${job.id}: AI parsed ${parsedData.skills.length} skills`);

  // ── Phase 5: Persist Verified Canonical resumeUrl & Parsed Profile (85%) ─────
  await job.updateProgress(85);
  const tDb0 = performance.now();
  const savedProfile = await persistFn({
    userId,
    resumeUrl: verifiedMeta.secureUrl,
    parsedData,
  });
  const dbPersistMs = performance.now() - tDb0;

  // ── Phase 6: Real-Time WebSocket Notification (100% Progress) ───────────────
  await job.updateProgress(100);
  emitUserFn(userId, 'resume:parsed', {
    jobId: job.id,
    resumeUrl: signCloudinaryResumeDeliveryUrl(verifiedMeta.secureUrl) ?? verifiedMeta.secureUrl,
    parsedSkills: savedProfile.parsedSkills,
    experienceYears: savedProfile.experienceYears,
    cgpa: savedProfile.cgpa,
    college: savedProfile.college,
    projects: parsedData.projects,
    skillCount: savedProfile.parsedSkills.length,
  });

  const timings: ResumeWorkerStageTimings = {
    jobId: String(job.id ?? ''),
    cloudinaryMetadataMs: Number(cloudinaryMetadataMs.toFixed(2)),
    fileDownloadMs: Number(fileDownloadMs.toFixed(2)),
    pdfValidationAndExtractionMs: Number(pdfValidationAndExtractionMs.toFixed(2)),
    geminiParseMs: Number(geminiParseMs.toFixed(2)),
    dbPersistMs: Number(dbPersistMs.toFixed(2)),
    totalWorkerMs: Number((performance.now() - totalStart).toFixed(2)),
  };
  options.onStageTiming?.(timings);

  console.log(
    `[BullMQ Worker] ✅ Job ${job.id} completed in ${timings.totalWorkerMs}ms. Notified user ${userId} via WebSocket.`,
  );
  return timings;
}

/**
 * Initializes and starts the BullMQ background worker.
 * Concurrency: 5 concurrent jobs running in parallel per worker process.
 */
export function createResumeWorker(options?: ResumeWorkerOptions): Worker<ResumeParseJobData> {
  const queueName = options?.queueName ?? RESUME_QUEUE_NAME;
  const emitUserFn = options?.emitUserEvent ?? emitToUser;

  const workerConnection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    connectTimeout: 10_000,
    keepAlive: 15_000,
    enableReadyCheck: false,
  });
  workerConnection.on('error', (err) => {
    console.error(`[BullMQ Worker:${queueName}] Redis error:`, err.message);
  });

  const worker = new Worker<ResumeParseJobData>(
    queueName,
    (job) => processResumeJob(job, options),
    {
      connection: workerConnection,
      concurrency: 5,
    },
  );

  worker.on('error', (err) => {
    console.error(`[BullMQ Worker:${queueName}] Worker error:`, err.message);
  });

  worker.on('completed', (job) => {
    console.log(`[BullMQ Worker] Job ${job.id} marked completed.`);
  });

  worker.on('failed', (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts?.attempts ?? 1;
    const isFinalFailure =
      err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    console.error(
      `[BullMQ Worker] Job ${job.id} failed (attempt ${job.attemptsMade}/${maxAttempts}, final=${isFinalFailure}):`,
      err.message,
    );

    if (isFinalFailure) {
      emitUserFn(job.data.userId, 'resume:parse-failed', {
        jobId: job.id,
        message:
          err instanceof UnrecoverableError
            ? err.message
            : 'AI skill extraction failed after retries. Please try again in a few moments.',
      });
    }
  });

  console.log(`🚀 [BullMQ Worker] Resume parser worker active on "${queueName}" (Concurrency: 5)`);
  return worker;
}
