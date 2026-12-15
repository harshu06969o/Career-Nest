/** Verify Cloudinary metadata and PDF contents before using Gemini or updating the profile. */
import { Worker, UnrecoverableError, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import 'dotenv/config';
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
  queueName?: string;
  parseResume?: typeof parseResumeWithLLM;
  metadataInspector?: CloudinaryMetadataInspector;
  downloader?: ResumePdfDownloader;
  persistProfile?: typeof defaultPersistVerifiedResumeProfile;
  emitUserEvent?: typeof emitToUser;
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

export async function processResumeJob(
  job: Pick<Job<ResumeParseJobData>, 'id' | 'data' | 'attemptsMade' | 'updateProgress'>,
  options: ResumeWorkerOptions = {},
): Promise<ResumeWorkerStageTimings> {
  const started = performance.now();
  const { userId, expectedPublicId } = job.data;
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  if (!cloudName) throw new UnrecoverableError('Server configuration error: CLOUDINARY_CLOUD_NAME is missing.');
  if (!expectedPublicId || canonicalizeStudentPublicId(expectedPublicId, userId) !== expectedPublicId) {
    throw new UnrecoverableError('Unauthorized or malformed resume publicId rejected by worker.');
  }

  // Measure only the work in each stage, excluding queue progress updates.
  const timings = {
    jobId: String(job.id ?? ''),
    cloudinaryMetadataMs: 0,
    fileDownloadMs: 0,
    pdfValidationAndExtractionMs: 0,
    geminiParseMs: 0,
    dbPersistMs: 0,
    totalWorkerMs: 0,
  };
  let resumeUrl: string;
  let text: string;
  try {
    await job.updateProgress(10);
    let start = performance.now();
    const meta = await inspectCloudinaryAssetMetadata(expectedPublicId, userId, cloudName, options.metadataInspector);
    resumeUrl = meta.secureUrl;
    timings.cloudinaryMetadataMs = elapsed(start);

    await job.updateProgress(25);
    start = performance.now();
    const pdf = meta.mockBuffer && !options.downloader
      ? meta.mockBuffer
      : await downloadValidatedCloudinaryPdf(resumeUrl, cloudName, options.downloader, expectedPublicId);
    timings.fileDownloadMs = elapsed(start);

    await job.updateProgress(45);
    start = performance.now();
    text = await extractTextFromPdfBuffer(pdf);
    timings.pdfValidationAndExtractionMs = elapsed(start);
  } catch (error) {
    // A bad file cannot improve on retry. Network and provider failures can.
    if (error instanceof PermanentResumeValidationError) throw new UnrecoverableError(error.message);
    throw error;
  }
  if (text.length < 20) {
    throw new UnrecoverableError('Your resume PDF appears empty or scanned. Please upload a standard text-based PDF.');
  }

  await job.updateProgress(65);
  const parse = options.parseResume ?? parseResumeWithLLM;
  const parseStart = performance.now();
  const parsedData = await parse(text);
  timings.geminiParseMs = elapsed(parseStart);

  await job.updateProgress(85);
  const persist = options.persistProfile ?? defaultPersistVerifiedResumeProfile;
  const saveStart = performance.now();
  const profile = await persist({ userId, resumeUrl, parsedData });
  timings.dbPersistMs = elapsed(saveStart);

  await job.updateProgress(100);
  const emit = options.emitUserEvent ?? emitToUser;
  emit(userId, 'resume:parsed', {
    jobId: job.id,
    resumeUrl: signCloudinaryResumeDeliveryUrl(resumeUrl) ?? resumeUrl,
    parsedSkills: profile.parsedSkills,
    experienceYears: profile.experienceYears,
    cgpa: profile.cgpa,
    college: profile.college,
    projects: parsedData.projects,
    skillCount: profile.parsedSkills.length,
  });
  timings.totalWorkerMs = elapsed(started);
  options.onStageTiming?.(timings);
  return timings;
}

function elapsed(start: number) {
  return Number((performance.now() - start).toFixed(2));
}

export function createResumeWorker(options: ResumeWorkerOptions = {}): Worker<ResumeParseJobData> {
  const queueName = options.queueName ?? RESUME_QUEUE_NAME;
  const emit = options.emitUserEvent ?? emitToUser;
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
      emit(job.data.userId, 'resume:parse-failed', {
        jobId: job.id,
        message:
          err instanceof UnrecoverableError
            ? err.message
            : 'AI skill extraction failed after retries. Please try again in a few moments.',
      });
    }
  });

  return worker;
}
