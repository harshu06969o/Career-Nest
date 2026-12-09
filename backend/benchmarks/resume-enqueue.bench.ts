/**
 * PHASE 1 PERFORMANCE & SECURITY LIVE VERIFICATION BENCHMARK
 * Measures real Express + HMAC uploadToken + real Upstash BullMQ + real Supabase Postgres
 * stage-by-stage timings, 5x duplicate token deduplication, worker security firewall,
 * exponential backoff retries, and UnrecoverableError fast-fail (mocking external Cloudinary/Gemini).
 */

import 'dotenv/config';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { UnrecoverableError } from 'bullmq';
import { io as ClientSocket } from 'socket.io-client';

process.env['DISABLE_RATE_LIMIT'] = 'true';

import prisma from '../src/config/prismaClient.js';
import redisClient from '../src/config/redisClient.js';
import { initSocketServer } from '../src/config/socketServer.js';
import { bullRedis, createResumeQueue } from '../src/config/bullmq.js';
import { verifyToken } from '../src/middlewares/auth.middleware.js';
import { uploadResumeOptional } from '../src/middlewares/upload.middleware.js';
import {
  getResumeUploadSignature,
  handleGetResumeStatus,
  handleUploadResume,
  type UploadResumeStageTimings,
} from '../src/controllers/student.controller.js';
import {
  createResumeWorker,
  type ResumeWorkerStageTimings,
} from '../src/workers/resumeParser.worker.js';
import { RESUME_FOLDER } from '../src/services/resumeUploadSecurity.service.js';

const RESULTS_DIR = path.resolve('benchmarks/results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

function buildPdfBuffer(textContent: string): Buffer {
  const escaped = textContent.replace(/[()\\]/g, '');
  const streamContent = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'ascii')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let doc = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(doc, 'ascii'));
    doc += obj;
  }
  const xrefOffset = Buffer.byteLength(doc, 'ascii');
  doc += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    doc += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  doc += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(doc, 'ascii');
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!.toFixed(2));
}

function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / Math.max(samples.length, 1);
  return {
    n: samples.length,
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    meanMs: Number(mean.toFixed(2)),
  };
}

async function run() {
  const jwtSecret = process.env['JWT_SECRET'];
  const cloudName = process.env['CLOUDINARY_CLOUD_NAME']?.trim() ?? '';
  if (!jwtSecret || !cloudName) {
    throw new Error('JWT_SECRET and CLOUDINARY_CLOUD_NAME must be configured in backend/.env');
  }

  const suffix = `${Date.now()}_${randomUUID().slice(0, 6)}`;
  const queueName = `resume-parse-bench-${suffix}`;
  const benchQueue = createResumeQueue(queueName);

  const apiTimings: UploadResumeStageTimings[] = [];
  const app = express();
  app.use(express.json());
  app.get('/api/student/resume-signature', verifyToken, getResumeUploadSignature);
  app.post('/api/student/resume', verifyToken, uploadResumeOptional, (req: Request, res: Response) => {
    void handleUploadResume(req, res, {
      queue: benchQueue,
      onTiming: (t) => apiTimings.push(t),
    });
  });
  app.get('/api/student/resume-status/:jobId', verifyToken, (req: Request, res: Response) => {
    void handleGetResumeStatus(req, res, { queue: benchQueue });
  });

  const httpServer: HttpServer = createServer(app);
  initSocketServer(httpServer);

  const validPdf = buildPdfBuffer('Harsh Chaturvedi Backend Engineer TypeScript Node.js PostgreSQL Redis BullMQ');
  const blankPdf = buildPdfBuffer('Hi');
  const htmlFakePdf = Buffer.from('<html><body>Disguised non-PDF file</body></html>', 'utf8');

  let worker: ReturnType<typeof createResumeWorker> | null = null;
  const createdEmails = [`__p1_stu1_${suffix}@careernest.invalid`, `__p1_stu2_${suffix}@careernest.invalid`];

  try {
    await Promise.race([
      bullRedis.ping(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Upstash Redis unavailable within 5s')), 5000),
      ),
    ]);
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
    const { port } = httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}/api`;

    const stu1User = await prisma.user.create({
      data: {
        email: createdEmails[0]!,
        passwordHash: 'bench_hash',
        role: 'STUDENT',
        studentProfile: {
          create: {
            firstName: 'Perf',
            lastName: 'Student1',
            college: 'IIIT',
            cgpa: 8.7,
            experienceYears: 1,
            parsedSkills: [],
          },
        },
      },
    });
    const stu2User = await prisma.user.create({
      data: {
        email: createdEmails[1]!,
        passwordHash: 'bench_hash',
        role: 'STUDENT',
        studentProfile: {
          create: {
            firstName: 'Other',
            lastName: 'Student2',
            college: 'IIIT',
            cgpa: 8.0,
            experienceYears: 0,
            parsedSkills: [],
          },
        },
      },
    });

    const token1 = jwt.sign({ userId: stu1User.id, role: 'STUDENT' }, jwtSecret, { expiresIn: '15m' });
    const token2 = jwt.sign({ userId: stu2User.id, role: 'STUDENT' }, jwtSecret, { expiresIn: '15m' });

    // =========================================================================
    // 1. SECURITY GATE REGRESSION TESTS (API SYNCHRONOUS REJECTIONS)
    // =========================================================================
    const sigRes = await fetch(`${baseUrl}/student/resume-signature`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const sigJson = (await sigRes.json()) as {
      data: { expectedPublicId: string; uploadToken: string };
    };

    const [enc, sig] = sigJson.data.uploadToken.split('.');
    const tamperedToken = `${enc}.${sig!.slice(0, -1)}${sig!.endsWith('A') ? 'B' : 'A'}`;

    const waitingBeforeAttacks = await benchQueue.getWaitingCount();
    const rejMissingToken = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ publicId: sigJson.data.expectedPublicId }),
    });
    const rejTamperedToken = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ publicId: sigJson.data.expectedPublicId, uploadToken: tamperedToken }),
    });
    const rejCrossUser = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({
        publicId: sigJson.data.expectedPublicId,
        uploadToken: sigJson.data.uploadToken,
      }),
    });
    const rejMismatchedPublicId = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        publicId: `${RESUME_FOLDER}/resume_${stu1User.id}_999999_other.pdf`,
        uploadToken: sigJson.data.uploadToken,
      }),
    });
    const rejArbitraryUrl = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        publicId: sigJson.data.expectedPublicId,
        uploadToken: sigJson.data.uploadToken,
        resumeUrl: 'http://169.254.169.254/latest/meta-data/',
      }),
    });

    // Expired token crafted with same key derivation
    const dedicated = process.env['RESUME_UPLOAD_SECRET']?.trim();
    const baseKey = process.env['CLOUDINARY_API_SECRET']?.trim() || jwtSecret;
    const signingKey = dedicated
      ? createHash('sha256').update(dedicated).digest()
      : createHmac('sha256', baseKey).update('careernest:resume-upload-token:v1').digest();
    const expPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        userId: stu1User.id,
        expectedPublicId: sigJson.data.expectedPublicId,
        nonce: 'deadbeefdeadbeefdeadbeefdeadbeef',
        iat: Date.now() - 120_000,
        exp: Date.now() - 10_000,
      }),
      'utf8',
    ).toString('base64url');
    const expSig = createHmac('sha256', signingKey).update(expPayload).digest('base64url');
    const rejExpiredToken = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        publicId: sigJson.data.expectedPublicId,
        uploadToken: `${expPayload}.${expSig}`,
      }),
    });
    const waitingAfterAttacks = await benchQueue.getWaitingCount();

    // =========================================================================
    // 2. HTTP 202 LATENCY BENCHMARK (3 WARMUP + 15 MEASURED OVER REAL UPSTASH BULLMQ)
    // =========================================================================
    apiTimings.length = 0;
    const signatureLatenciesMs: number[] = [];
    const totalHttp202Ms: number[] = [];
    const benchJobsToRemove: string[] = [];

    for (let i = 0; i < 18; i++) {
      const ts0 = performance.now();
      const sRes = await fetch(`${baseUrl}/student/resume-signature`, {
        headers: { Authorization: `Bearer ${token1}` },
      });
      const sigMs = performance.now() - ts0;
      const sJson = (await sRes.json()) as { data: { expectedPublicId: string; uploadToken: string } };

      const t202_0 = performance.now();
      const postRes = await fetch(`${baseUrl}/student/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({
          publicId: sJson.data.expectedPublicId,
          uploadToken: sJson.data.uploadToken,
        }),
      });
      const elapsed202 = performance.now() - t202_0;
      const postJson = (await postRes.json()) as { data: { jobId: string } };
      if (postRes.status !== 202 || !postJson.data?.jobId) {
        throw new Error(`Expected 202 from POST /student/resume, got ${postRes.status}`);
      }
      benchJobsToRemove.push(postJson.data.jobId);
      if (i >= 3) {
        signatureLatenciesMs.push(sigMs);
        totalHttp202Ms.push(elapsed202);
      }
    }

    const measuredSubStages = apiTimings.slice(3);
    for (const jid of benchJobsToRemove) {
      await benchQueue.getJob(jid).then((j) => j?.remove());
    }

    // =========================================================================
    // 3. SIMULTANEOUS 5x TOKEN DEDUPLICATION + END-TO-END WORKER STAGE TIMINGS
    // =========================================================================
    const sock1 = ClientSocket(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      auth: { token: token1 },
    });
    await new Promise<void>((resolve, reject) => {
      sock1.once('connect', resolve);
      sock1.once('connect_error', reject);
    });

    const parsedEvents: Array<Record<string, unknown>> = [];
    const parseFailedEvents: Array<Record<string, unknown>> = [];
    sock1.on('resume:parsed', (evt: Record<string, unknown>) => parsedEvents.push(evt));
    sock1.on('resume:parse-failed', (evt: Record<string, unknown>) => parseFailedEvents.push(evt));

    const dupSigRes = await fetch(`${baseUrl}/student/resume-signature`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const dupSig = (await dupSigRes.json()) as {
      data: { expectedPublicId: string; uploadToken: string };
    };

    const htmlSigRes = await fetch(`${baseUrl}/student/resume-signature`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const htmlSig = (await htmlSigRes.json()) as {
      data: { expectedPublicId: string; uploadToken: string };
    };

    const badMetaSigRes = await fetch(`${baseUrl}/student/resume-signature`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const badMetaSig = (await badMetaSigRes.json()) as {
      data: { expectedPublicId: string; uploadToken: string };
    };

    const blankSigRes = await fetch(`${baseUrl}/student/resume-signature`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const blankSig = (await blankSigRes.json()) as {
      data: { expectedPublicId: string; uploadToken: string };
    };

    // Start worker with mocked external Cloudinary metadata/download & Gemini LLM, real Postgres + Socket
    const workerTimingsRecorded: ResumeWorkerStageTimings[] = [];
    const retryAttemptTimestamps: number[] = [];
    const retryAttemptsObserved: number[] = [];
    const jobExecutionsByPublicId = new Map<string, number>();
    let geminiCallsForDisguisedOrInvalid = 0;

    const htmlMap = new Set([htmlSig.data.expectedPublicId]);
    const badMetaMap = new Set([badMetaSig.data.expectedPublicId]);

    worker = createResumeWorker({
      queueName,
      metadataInspector: async (expectedPublicId) => {
        jobExecutionsByPublicId.set(
          expectedPublicId,
          (jobExecutionsByPublicId.get(expectedPublicId) ?? 0) + 1,
        );
        if (badMetaMap.has(expectedPublicId)) {
          return {
            publicId: expectedPublicId,
            resourceType: 'image', // Forbidden resourceType mismatch!
            bytes: validPdf.length,
            secureUrl: `https://res.cloudinary.com/${cloudName}/image/upload/v1/${expectedPublicId}`,
          };
        }
        return {
          publicId: expectedPublicId,
          resourceType: 'raw',
          bytes: htmlMap.has(expectedPublicId) ? htmlFakePdf.length : validPdf.length,
          secureUrl: `https://res.cloudinary.com/${cloudName}/raw/upload/v1733600000/${expectedPublicId}`,
        };
      },
      downloader: async (url) => {
        if (url.includes(htmlSig.data.expectedPublicId)) return htmlFakePdf;
        if (url.includes(blankSig.data.expectedPublicId)) return blankPdf;
        return validPdf;
      },
      parseResume: async (rawText) => {
        if (!rawText.toLowerCase().includes('typescript')) {
          geminiCallsForDisguisedOrInvalid += 1;
        }
        if (rawText.toLowerCase().includes('typescript')) {
          const attempt = retryAttemptsObserved.length + 1;
          retryAttemptsObserved.push(attempt);
          retryAttemptTimestamps.push(Date.now());
          if (attempt <= 2) {
            throw new Error(`Simulated transient LLM 429 rate-limit attempt ${attempt}`);
          }
        }
        return {
          skills: ['typescript', 'node.js', 'postgresql', 'redis'],
          experienceYears: 1.5,
          projects: ['CareerNest Verification'],
          cgpa: 8.8,
          college: 'IIIT Agartala',
        };
      },
      onStageTiming: (t) => workerTimingsRecorded.push(t),
    });

    // Fire 5 simultaneous submissions using exact same valid token -> must execute only 1 job!
    const concurrent5x = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/student/resume`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
          body: JSON.stringify({
            publicId: dupSig.data.expectedPublicId,
            uploadToken: dupSig.data.uploadToken,
          }),
        }).then(async (r) => ({
          status: r.status,
          json: (await r.json()) as { data: { jobId: string; status: string } },
        })),
      ),
    );
    const validJobId = concurrent5x[0]!.json.data.jobId;

    // Also submit disguised HTML, mismatched Cloudinary resourceType, and blank PDF
    const [htmlPost, badMetaPost, blankPost] = await Promise.all([
      fetch(`${baseUrl}/student/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({
          publicId: htmlSig.data.expectedPublicId,
          uploadToken: htmlSig.data.uploadToken,
        }),
      }).then((r) => r.json() as Promise<{ data: { jobId: string } }>),
      fetch(`${baseUrl}/student/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({
          publicId: badMetaSig.data.expectedPublicId,
          uploadToken: badMetaSig.data.uploadToken,
        }),
      }).then((r) => r.json() as Promise<{ data: { jobId: string } }>),
      fetch(`${baseUrl}/student/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({
          publicId: blankSig.data.expectedPublicId,
          uploadToken: blankSig.data.uploadToken,
        }),
      }).then((r) => r.json() as Promise<{ data: { jobId: string } }>),
    ]);

    const invalidAttempts = new Map<string, number>();
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Phase 1 live worker verification timed out')),
        35_000,
      );
      let completedValid = false;
      let failedHtml = false;
      let failedBadMeta = false;
      let failedBlank = false;

      const checkDone = () => {
        if (completedValid && failedHtml && failedBadMeta && failedBlank) {
          clearTimeout(timeout);
          resolve();
        }
      };

      worker!.on('completed', (j) => {
        if (j.id === validJobId) {
          completedValid = true;
          checkDone();
        }
      });
      worker!.on('failed', (j, err) => {
        if (!j || !(err instanceof UnrecoverableError)) return;
        invalidAttempts.set(j.id!, j.attemptsMade);
        if (j.id === htmlPost.data.jobId) failedHtml = true;
        if (j.id === badMetaPost.data.jobId) failedBadMeta = true;
        if (j.id === blankPost.data.jobId) failedBlank = true;
        checkDone();
      });
    });

    await new Promise((r) => setTimeout(r, 200));

    // Resubmit the exact same completed token sequentially -> must return completed status & NOT re-run
    const resubmitCompletedRes = await fetch(`${baseUrl}/student/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        publicId: dupSig.data.expectedPublicId,
        uploadToken: dupSig.data.uploadToken,
      }),
    });
    const resubmitCompletedJson = (await resubmitCompletedRes.json()) as {
      data: { jobId: string; status: string };
    };

    const statusPollValid = await fetch(`${baseUrl}/student/resume-status/${validJobId}`, {
      headers: { Authorization: `Bearer ${token1}` },
    }).then((r) => r.json() as Promise<{ data: { status: string } }>);
    const statusPollHtml = await fetch(`${baseUrl}/student/resume-status/${htmlPost.data.jobId}`, {
      headers: { Authorization: `Bearer ${token1}` },
    }).then((r) => r.json() as Promise<{ data: { status: string; failedReason?: string } }>);
    const crossUserPollStatus = await fetch(`${baseUrl}/student/resume-status/${validJobId}`, {
      headers: { Authorization: `Bearer ${token2}` },
    }).then((r) => r.status);

    const dbProfileAfter = await prisma.studentProfile.findUnique({ where: { userId: stu1User.id } });
    sock1.disconnect();

    const backoffGapsMs =
      retryAttemptTimestamps.length >= 3
        ? [
            retryAttemptTimestamps[1]! - retryAttemptTimestamps[0]!,
            retryAttemptTimestamps[2]! - retryAttemptTimestamps[1]!,
          ]
        : [];

    const report = {
      timestamp: new Date().toISOString(),
      environment: {
        os: `${os.platform()} ${os.release()}`,
        cpu: os.cpus()[0]?.model,
        nodeVersion: process.version,
        redisTarget: 'Remote Upstash Redis (WAN TLS)',
        dbTarget: 'Remote Supabase PostgreSQL (WAN TLS Pooler)',
        notes: 'API measures real Express + HMAC token verification + real Upstash BullMQ enqueue. Worker measures real BullMQ execution + real pdf-parse + real Supabase upsert with mocked Cloudinary/Gemini.',
      },
      previousBaselineFromEarlierRun: {
        preSecurityRunMs: { p50: 462.65, p95: 499.36 },
        withSyncValidationInApiMs: { p50: 1463.48, p95: 2293.48 },
      },
      afterOptimizationHttp202Benchmark: {
        signatureEndpointLatencyMs: summarize(signatureLatenciesMs),
        postResumeHttp202Ms: summarize(totalHttp202Ms),
        rawHttp202SamplesMs: totalHttp202Ms.map((v) => Number(v.toFixed(2))),
        apiInternalStagesMeanMs: {
          uploadTokenValidationMs: Number(
            (
              measuredSubStages.reduce((a, b) => a + b.uploadTokenValidationMs, 0) /
              Math.max(measuredSubStages.length, 1)
            ).toFixed(3),
          ),
          bullmqEnqueueMs: Number(
            (
              measuredSubStages.reduce((a, b) => a + b.bullmqEnqueueMs, 0) /
              Math.max(measuredSubStages.length, 1)
            ).toFixed(3),
          ),
          bullmqJobStateMs: Number(
            (
              measuredSubStages.reduce((a, b) => a + b.bullmqJobStateMs, 0) /
              Math.max(measuredSubStages.length, 1)
            ).toFixed(3),
          ),
        },
      },
      workerStageTimings: workerTimingsRecorded,
      duplicateTokenConcurrency5x: {
        statuses: concurrent5x.map((x) => x.status),
        distinctJobIds: new Set(concurrent5x.map((x) => x.json.data.jobId)).size,
        jobId: validJobId,
        workerExecutionsCountForValidAsset: jobExecutionsByPublicId.get(dupSig.data.expectedPublicId) ?? 0,
        resubmitAfterCompletionStatus: resubmitCompletedRes.status,
        resubmitAfterCompletionReturnedJobStatus: resubmitCompletedJson.data.status,
      },
      securityAssertions: {
        apiRejectedStatuses: {
          missingToken: rejMissingToken.status,
          tamperedToken: rejTamperedToken.status,
          expiredToken: rejExpiredToken.status,
          crossUserToken: rejCrossUser.status,
          mismatchedPublicId: rejMismatchedPublicId.status,
          arbitraryClientUrl: rejArbitraryUrl.status,
          queueWaitingDeltaAfterAttacks: waitingAfterAttacks - waitingBeforeAttacks,
        },
        workerFirewall: {
          disguisedHtmlAttempts: invalidAttempts.get(htmlPost.data.jobId),
          disguisedHtmlPollStatus: statusPollHtml.data.status,
          disguisedHtmlFailedReason: statusPollHtml.data.failedReason,
          badResourceTypeAttempts: invalidAttempts.get(badMetaPost.data.jobId),
          blankPdfAttempts: invalidAttempts.get(blankPost.data.jobId),
          geminiCallsForInvalidOrDisguisedAssets: geminiCallsForDisguisedOrInvalid,
          socketParseFailedEventsReceived: parseFailedEvents.length,
        },
        transientRetryAndPersistence: {
          attemptsRecorded: retryAttemptsObserved,
          backoffGapsMs,
          validJobPollStatus: statusPollValid.data.status,
          crossUserStatusPollBlockedStatus: crossUserPollStatus,
          socketParsedEventsReceived: parsedEvents.length,
          verifiedCanonicalUrlSavedInPostgres:
            dbProfileAfter?.resumeUrl ===
            `https://res.cloudinary.com/${cloudName}/raw/upload/v1733600000/${dupSig.data.expectedPublicId}`,
          persistedParsedSkills: dbProfileAfter?.parsedSkills,
        },
      },
    };

    const outPath = path.join(RESULTS_DIR, 'phase1-resume-perf-results.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (worker) await worker.close().catch(() => {});
    if (bullRedis.status === 'ready') {
      await benchQueue.obliterate({ force: true }).catch(() => {});
      await benchQueue.close().catch(() => {});
      await bullRedis.quit().catch(() => {});
    } else {
      bullRedis.disconnect();
    }
    await prisma.user.deleteMany({ where: { email: { startsWith: '__p1_' } } }).catch(() => {});
    redisClient.disconnect();
    await prisma.$disconnect().catch(() => {});
    httpServer.closeAllConnections?.();
    httpServer.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.log('Phase 1 audit failed:', err instanceof Error ? err.stack : err);
    process.exit(1);
  });
