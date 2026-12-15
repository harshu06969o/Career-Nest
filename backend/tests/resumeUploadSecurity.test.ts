/**
 * Phase 1 Security & Pipeline Regression Tests for Signed Resume Uploads,
 * Deterministic BullMQ Job Deduplication, Worker Asset/Download/PDF Firewalls,
 * and Multipart Validation.
 */

import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UnrecoverableError } from 'bullmq';

import { bullRedis, bullEventsRedis } from '../src/config/bullmq.js';
import { uploadResumeOptional } from '../src/middlewares/upload.middleware.js';
import {
  RESUME_FOLDER,
  MAX_RESUME_BYTES,
  canonicalizeStudentPublicId,
  validateCloudinaryTargetParams,
  verifyPdfBufferContent,
  issueSignedUploadIntent,
  verifySignedUploadRequest,
  downloadValidatedCloudinaryPdf,
  signCloudinaryResumeDeliveryUrl,
  setResumeMetadataInspectorForTest,
  setResumeDownloaderForTest,
  setResumeFetchForTest,
} from '../src/services/resumeUploadSecurity.service.js';
import { handleGetResumeStatus, handleUploadResume } from '../src/controllers/student.controller.js';
import { processResumeJob } from '../src/workers/resumeParser.worker.js';

function buildMinimalValidPdfBuffer(bodyText = 'Harsh Chaturvedi TypeScript Node PostgreSQL Redis') {
  const safeText = bodyText.replace(/[()\\]/g, '');
  const streamContent = `BT /F1 12 Tf 72 720 Td (${safeText}) Tj ET`;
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
  doc += `xref\n0 ${objects.length + 1}\n`;
  doc += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    doc += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  doc += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(doc, 'ascii');
}

function createAtomicMockBullQueue() {
  const jobs = new Map<string, { id: string; data: unknown; opts: unknown; state: string }>();
  let addInvocations = 0;
  let queueLock = Promise.resolve();

  return {
    jobs,
    getAddInvocations: () => addInvocations,
    setState: (jobId: string, state: string) => {
      const entry = jobs.get(jobId);
      if (entry) entry.state = state;
    },
    queue: {
      add: async (_name: string, data: unknown, opts?: { jobId?: string }) => {
        const run = async () => {
          await new Promise((r) => setTimeout(r, 2));
          addInvocations += 1;
          const jobId = opts?.jobId ?? `auto-${addInvocations}`;
          if (!jobs.has(jobId)) {
            jobs.set(jobId, { id: jobId, data, opts, state: 'waiting' });
          }
          return { id: jobId };
        };
        const p = queueLock.then(run, run);
        queueLock = p.then(
          () => undefined,
          () => undefined,
        );
        return p;
      },
      getJobState: async (jobId: string) => {
        return jobs.get(jobId)?.state ?? 'unknown';
      },
    },
  };
}

describe('Phase 1 Resume Upload Security, Token Deduplication & Worker Validation', () => {
  const cloudName = 'demo_cloud';
  const studentA = 'user_student_A';
  const studentB = 'user_student_B';

  before(() => {
    bullRedis.disconnect();
    bullEventsRedis.disconnect();
    process.env['RESUME_UPLOAD_SECRET'] = 'test-dedicated-upload-hmac-secret-32chars!';
    process.env['CLOUDINARY_CLOUD_NAME'] = cloudName;
  });

  after(() => {
    bullRedis.disconnect();
    bullEventsRedis.disconnect();
  });

  afterEach(() => {
    setResumeMetadataInspectorForTest(null);
    setResumeDownloaderForTest(null);
    setResumeFetchForTest(null);
  });

  it('canonicalizes publicId and validates strict Cloudinary HTTPS origin rules', () => {
    const pub = `${RESUME_FOLDER}/resume_${studentA}_17000_xyz.pdf`;
    const validUrl = `https://res.cloudinary.com/${cloudName}/raw/upload/v1733600000/${pub}`;

    assert.equal(canonicalizeStudentPublicId(`resume_${studentA}_17000_xyz.pdf`, studentA), pub);
    assert.equal(canonicalizeStudentPublicId(`resume_${studentB}_17000_xyz.pdf`, studentA), null);
    assert.equal(canonicalizeStudentPublicId(`resume_${studentA}_17000_xyz.txt`, studentA), null);
    assert.equal(canonicalizeStudentPublicId(`../other/resume_${studentA}_1.pdf`, studentA), null);

    assert.ok(validateCloudinaryTargetParams(validUrl, pub, studentA, cloudName));
    assert.equal(validateCloudinaryTargetParams(`${validUrl}?evil=1`, pub, studentA, cloudName), null);
    assert.equal(
      validateCloudinaryTargetParams(
        validUrl.replace('https://', 'http://'),
        pub,
        studentA,
        cloudName,
      ),
      null,
    );
    assert.equal(
      validateCloudinaryTargetParams(
        `https://res.cloudinary.com/${cloudName}/image/upload/v1/${pub}`,
        pub,
        studentA,
        cloudName,
      ),
      null,
    );
  });

  it('rejects missing, tampered, expired, mismatched, and cross-user uploadTokens cleanly', () => {
    const issued = issueSignedUploadIntent(studentA);

    // Valid token + publicId passes in <1ms without network calls
    const valid = verifySignedUploadRequest({
      uploadToken: issued.uploadToken,
      rawPublicId: issued.shortPublicId,
      userId: studentA,
      cloudName,
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.ok(!valid.jobId.includes(':'));
      assert.equal(valid.expectedPublicId, issued.expectedPublicId);
    }

    // Missing token -> 403 (zero unsigned fallback)
    const missing = verifySignedUploadRequest({
      uploadToken: undefined,
      rawPublicId: issued.expectedPublicId,
      userId: studentA,
      cloudName,
    });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.status, 403);

    // Single-character tampered HMAC signature -> 403
    const [enc, sig] = issued.uploadToken.split('.');
    const flippedSig = `${sig!.slice(0, -1)}${sig!.endsWith('A') ? 'B' : 'A'}`;
    const tampered = verifySignedUploadRequest({
      uploadToken: `${enc}.${flippedSig}`,
      rawPublicId: issued.expectedPublicId,
      userId: studentA,
      cloudName,
    });
    assert.equal(tampered.ok, false);
    if (!tampered.ok) assert.equal(tampered.status, 403);

    // Expired token -> 403
    const expiredPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        userId: studentA,
        expectedPublicId: issued.expectedPublicId,
        nonce: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
        iat: Date.now() - 120_000,
        exp: Date.now() - 10_000,
      }),
      'utf8',
    ).toString('base64url');
    const dedicatedKey = createHash('sha256')
      .update(process.env['RESUME_UPLOAD_SECRET']!)
      .digest();
    const expiredSig = createHmac('sha256', dedicatedKey)
      .update(expiredPayload)
      .digest('base64url');
    const expiredCheck = verifySignedUploadRequest({
      uploadToken: `${expiredPayload}.${expiredSig}`,
      rawPublicId: issued.expectedPublicId,
      userId: studentA,
      cloudName,
    });
    assert.equal(expiredCheck.ok, false);
    if (!expiredCheck.ok) assert.equal(expiredCheck.status, 403);

    // Cross-user submission -> 403
    const crossUser = verifySignedUploadRequest({
      uploadToken: issued.uploadToken,
      rawPublicId: issued.expectedPublicId,
      userId: studentB,
      cloudName,
    });
    assert.equal(crossUser.ok, false);
    if (!crossUser.ok) assert.equal(crossUser.status, 403);

    // Mismatched publicId -> 400
    const mismatchedPub = verifySignedUploadRequest({
      uploadToken: issued.uploadToken,
      rawPublicId: `${RESUME_FOLDER}/resume_${studentA}_99999_other.pdf`,
      userId: studentA,
      cloudName,
    });
    assert.equal(mismatchedPub.ok, false);
    if (!mismatchedPub.ok) assert.equal(mismatchedPub.status, 400);

    // Arbitrary SSRF URL hint rejected -> 400
    const evilUrl = verifySignedUploadRequest({
      uploadToken: issued.uploadToken,
      rawPublicId: issued.expectedPublicId,
      rawUrl: 'http://169.254.169.254/latest/meta-data/',
      userId: studentA,
      cloudName,
    });
    assert.equal(evilUrl.ok, false);
    if (!evilUrl.ok) assert.equal(evilUrl.status, 400);
  });

  it('deduplicates simultaneous and sequential token submissions to one BullMQ jobId with age-only retention', async () => {
    const mockQueue = createAtomicMockBullQueue();
    const app = express();
    app.use(express.json());
    app.post('/resume', (req: Request, res: Response) => {
      req.user = { userId: studentA, email: 'stuA@example.com', role: 'STUDENT' };
      void handleUploadResume(req, res, { queue: mockQueue.queue as never });
    });

    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;

    try {
      const issued = issueSignedUploadIntent(studentA);

      // 5 simultaneous submissions using exact same signed uploadToken
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          fetch(`http://127.0.0.1:${port}/resume`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              publicId: issued.expectedPublicId,
              uploadToken: issued.uploadToken,
            }),
          }).then(async (r) => ({
            status: r.status,
            json: (await r.json()) as { data: { jobId: string; status: string; resumeUrl?: string } },
          })),
        ),
      );

      for (const r of responses) {
        assert.equal(r.status, 202);
        assert.equal('resumeUrl' in r.json.data, false);
      }
      const uniqueJobIds = new Set(responses.map((r) => r.json.data.jobId));
      assert.equal(uniqueJobIds.size, 1);
      assert.equal(mockQueue.jobs.size, 1);

      const singleJobId = responses[0]!.json.data.jobId;
      assert.ok(!singleJobId.includes(':'));
      const storedOpts = mockQueue.jobs.get(singleJobId)!.opts as {
        removeOnComplete: { age: number; count?: number };
        removeOnFail: { age: number; count?: number };
      };
      assert.equal(storedOpts.removeOnComplete.age, 86_400);
      assert.equal(storedOpts.removeOnComplete.count, undefined);
      assert.equal(storedOpts.removeOnFail.age, 86_400);

      // Mark job completed & resubmit same valid token -> returns existing jobId + completed status
      mockQueue.setState(singleJobId, 'completed');
      const retryRes = await fetch(`http://127.0.0.1:${port}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicId: issued.expectedPublicId,
          uploadToken: issued.uploadToken,
        }),
      });
      const retryJson = (await retryRes.json()) as { data: { jobId: string; status: string } };
      assert.equal(retryRes.status, 202);
      assert.equal(retryJson.data.jobId, singleJobId);
      assert.equal(retryJson.data.status, 'completed');
      assert.equal(mockQueue.jobs.size, 1);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('enforces worker Cloudinary metadata, download SSRF/redirect/size, and PDF firewalls before Gemini', async () => {
    const validPdf = buildMinimalValidPdfBuffer();
    const issued = issueSignedUploadIntent(studentA);
    const canonicalUrl = `https://res.cloudinary.com/${cloudName}/raw/upload/v1733600000/${issued.expectedPublicId}`;
    let geminiCalls = 0;
    let persistedCalls = 0;
    const emittedEvents: Array<{ userId: string; event: string; data: unknown }> = [];

    const mockParse = async () => {
      geminiCalls += 1;
      return {
        skills: ['typescript', 'postgresql'],
        experienceYears: 1.5,
        projects: ['CareerNest'],
        cgpa: 8.8,
        college: 'IIIT',
      };
    };

    const mockPersist = async (p: { userId: string; resumeUrl: string; parsedData: { skills: string[] } }) => {
      persistedCalls += 1;
      return {
        id: 'sp_1',
        userId: p.userId,
        firstName: 'Ada',
        lastName: 'Lovelace',
        college: 'IIIT',
        cgpa: 8.8,
        experienceYears: 1.5,
        resumeUrl: p.resumeUrl,
        parsedSkills: p.parsedData.skills,
      };
    };

    const baseJob = {
      id: 'resume-worker-test-1',
      data: { expectedPublicId: issued.expectedPublicId, userId: studentA },
      attemptsMade: 0,
      updateProgress: async () => {},
    };

    // 1. Happy path -> validates metadata, downloads, parses PDF, calls Gemini ONCE, persists verified URL
    const timings = await processResumeJob(baseJob, {
      parseResume: mockParse,
      persistProfile: mockPersist as never,
      emitUserEvent: (userId, event, data) => emittedEvents.push({ userId, event, data }),
      metadataInspector: async (expectedPublicId) => ({
        publicId: expectedPublicId,
        resourceType: 'raw',
        bytes: validPdf.length,
        secureUrl: canonicalUrl,
      }),
      downloader: async () => validPdf,
    });
    assert.equal(geminiCalls, 1);
    assert.equal(persistedCalls, 1);
    assert.equal(emittedEvents.some((e) => e.event === 'resume:parsed'), true);
    assert.ok(timings.totalWorkerMs >= 0);

    // Reset counters for negative security scenarios — Gemini & DB MUST NEVER execute!
    geminiCalls = 0;
    persistedCalls = 0;

    // 2. Non-PDF HTML disguised as .pdf -> UnrecoverableError, 0 Gemini calls
    await assert.rejects(
      processResumeJob(baseJob, {
        parseResume: mockParse,
        persistProfile: mockPersist as never,
        metadataInspector: async (expectedPublicId) => ({
          publicId: expectedPublicId,
          resourceType: 'raw',
          bytes: 50,
          secureUrl: canonicalUrl,
        }),
        downloader: async () => Buffer.from('<html><script>alert(1)</script></html>', 'utf8'),
      }),
      UnrecoverableError,
    );
    assert.equal(geminiCalls, 0);
    assert.equal(persistedCalls, 0);

    // 3. Corrupt PDF / spoofed %PDF- garbage -> UnrecoverableError, 0 Gemini calls
    await assert.rejects(
      processResumeJob(baseJob, {
        parseResume: mockParse,
        persistProfile: mockPersist as never,
        metadataInspector: async (expectedPublicId) => ({
          publicId: expectedPublicId,
          resourceType: 'raw',
          bytes: 60,
          secureUrl: canonicalUrl,
        }),
        downloader: async () => Buffer.from('%PDF-1.4\nnot-a-valid-xref-pdf', 'utf8'),
      }),
      UnrecoverableError,
    );
    assert.equal(geminiCalls, 0);

    // 4. Cloudinary resource_type mismatch ('image') -> UnrecoverableError, 0 Gemini calls
    await assert.rejects(
      processResumeJob(baseJob, {
        parseResume: mockParse,
        persistProfile: mockPersist as never,
        metadataInspector: async (expectedPublicId) => ({
          publicId: expectedPublicId,
          resourceType: 'image',
          bytes: validPdf.length,
          secureUrl: `https://res.cloudinary.com/${cloudName}/image/upload/v1/${issued.expectedPublicId}`,
        }),
        downloader: async () => validPdf,
      }),
      UnrecoverableError,
    );
    assert.equal(geminiCalls, 0);

    // 5. Cross-user job payload rejected inside worker -> UnrecoverableError
    await assert.rejects(
      processResumeJob(
        { ...baseJob, data: { expectedPublicId: issued.expectedPublicId, userId: studentB } },
        { parseResume: mockParse, persistProfile: mockPersist as never },
      ),
      UnrecoverableError,
    );
    assert.equal(geminiCalls, 0);

    // 6. Arbitrary URLs (SSRF metadata, localhost, http) rejected by downloader
    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:5000/secret',
      'https://evil.com/demo_cloud/raw/upload/resume.pdf',
      `${canonicalUrl}?transform=evil`,
    ]) {
      await assert.rejects(downloadValidatedCloudinaryPdf(badUrl, cloudName));
    }

    // 7. Unsafe 302 HTTP redirect blocked immediately -> UnrecoverableError, 0 Gemini calls
    setResumeFetchForTest(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        }),
    );
    await assert.rejects(
      processResumeJob(baseJob, {
        parseResume: mockParse,
        persistProfile: mockPersist as never,
        metadataInspector: async (expectedPublicId) => ({
          publicId: expectedPublicId,
          resourceType: 'raw',
          bytes: validPdf.length,
          secureUrl: canonicalUrl,
        }),
      }),
      UnrecoverableError,
    );
    assert.equal(geminiCalls, 0);

    // 8. Streaming download exceeding 5 MB limit aborted & rejected -> UnrecoverableError
    const oversizedChunk = new Uint8Array(2 * 1024 * 1024);
    setResumeFetchForTest(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(oversizedChunk);
              controller.enqueue(oversizedChunk);
              controller.enqueue(oversizedChunk); // 6 MB > 5 MB cap
              controller.close();
            },
          }),
          { status: 200 },
        ),
    );
    await assert.rejects(
      processResumeJob(baseJob, {
        parseResume: mockParse,
        persistProfile: mockPersist as never,
        metadataInspector: async (expectedPublicId) => ({
          publicId: expectedPublicId,
          resourceType: 'raw',
          bytes: validPdf.length,
          secureUrl: canonicalUrl,
        }),
      }),
      UnrecoverableError,
    );
    assert.equal(geminiCalls, 0);
    assert.equal(persistedCalls, 0);
  });

  it('rejects renamed HTML and spoofed-%PDF- multipart uploads before reaching controller', async () => {
    const miniApp = express();
    miniApp.post('/upload', uploadResumeOptional, (_req, res) => {
      res.status(200).json({ ok: true });
    });

    const server = createServer(miniApp);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;

    try {
      const f1 = new FormData();
      f1.append('resume', new Blob(['<html>fake</html>'], { type: 'application/pdf' }), 'renamed.pdf');
      const r1 = await fetch(`http://127.0.0.1:${port}/upload`, { method: 'POST', body: f1 });
      assert.equal(r1.status, 400);

      const f2 = new FormData();
      f2.append('resume', new Blob(['%PDF-1.4\nnot-real-pdf-structure'], { type: 'application/pdf' }), 'spoofed.pdf');
      const r2 = await fetch(`http://127.0.0.1:${port}/upload`, { method: 'POST', body: f2 });
      assert.equal(r2.status, 400);

      const f3 = new FormData();
      f3.append('resume', new Blob([buildMinimalValidPdfBuffer()], { type: 'application/pdf' }), 'valid.pdf');
      const r3 = await fetch(`http://127.0.0.1:${port}/upload`, { method: 'POST', body: f3 });
      assert.equal(r3.status, 200);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('recovers from Cloudinary HTTP 401 blocked-PDF CDN delivery via signed api.cloudinary.com download URL', async () => {
    const prevKey = process.env['CLOUDINARY_API_KEY'];
    const prevSecret = process.env['CLOUDINARY_API_SECRET'];
    process.env['CLOUDINARY_API_KEY'] = '123456789012345';
    process.env['CLOUDINARY_API_SECRET'] = 'test_cloudinary_api_secret_value';

    try {
      const issued = issueSignedUploadIntent(studentA);
      const canonicalUrl = `https://res.cloudinary.com/${cloudName}/raw/upload/v1733600000/${issued.expectedPublicId}`;
      const validPdf = buildMinimalValidPdfBuffer('Harsh TypeScript PostgreSQL Redis');

      const seenUrls: string[] = [];
      setResumeFetchForTest(async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.startsWith(`https://res.cloudinary.com/${cloudName}/raw/upload/`)) {
          return new Response('deny or ACL failure', {
            status: 401,
            headers: { 'x-cld-error': 'deny or ACL failure' },
          });
        }
        if (url.startsWith(`https://api.cloudinary.com/v1_1/${cloudName}/raw/download`)) {
          return new Response(new Uint8Array(validPdf), { status: 200 });
        }
        return new Response('unexpected URL', { status: 500 });
      });

      // Without fallback publicId, 401 must still fail permanently
      await assert.rejects(downloadValidatedCloudinaryPdf(canonicalUrl, cloudName));

      let persistedUrl = '';
      let emittedUrl = '';
      const timings = await processResumeJob(
        {
          id: 'resume-401-recovery-test',
          data: { expectedPublicId: issued.expectedPublicId, userId: studentA },
          attemptsMade: 0,
          updateProgress: async () => undefined,
        },
        {
          metadataInspector: async (expectedPublicId) => ({
            publicId: expectedPublicId,
            resourceType: 'raw',
            bytes: validPdf.length,
            secureUrl: canonicalUrl,
          }),
          parseResume: async () => ({
            skills: ['typescript', 'postgresql'],
            experienceYears: 1,
            projects: ['CareerNest'],
            cgpa: 8.8,
            college: 'IIIT',
          }),
          persistProfile: (async (p: { resumeUrl: string }) => {
            persistedUrl = p.resumeUrl;
            return {
              parsedSkills: ['typescript', 'postgresql'],
              experienceYears: 1,
              cgpa: 8.8,
              college: 'IIIT',
            };
          }) as never,
          emitUserEvent: (_uid, _evt, data) => {
            emittedUrl = (data as { resumeUrl: string }).resumeUrl;
          },
        },
      );

      assert.ok(timings.totalWorkerMs >= 0);
      assert.equal(seenUrls.some((u) => u.startsWith(`https://res.cloudinary.com/${cloudName}/raw/upload/`)), true);
      assert.equal(seenUrls.some((u) => u.startsWith(`https://api.cloudinary.com/v1_1/${cloudName}/raw/download`) && u.includes('signature=')), true);
      assert.equal(persistedUrl, canonicalUrl);
      assert.ok(emittedUrl.startsWith(`https://api.cloudinary.com/v1_1/${cloudName}/raw/download`));

      // Signing helper keeps canonical .pdf signed and leaves non-Cloudinary links untouched
      const apiSigned = signCloudinaryResumeDeliveryUrl(canonicalUrl);
      assert.ok(apiSigned && apiSigned.includes('/raw/download') && apiSigned.includes('signature='));
      assert.equal(signCloudinaryResumeDeliveryUrl('https://evil.example.com/a.pdf'), 'https://evil.example.com/a.pdf');
    } finally {
      setResumeFetchForTest(null);
      if (prevKey === undefined) delete process.env['CLOUDINARY_API_KEY'];
      else process.env['CLOUDINARY_API_KEY'] = prevKey;
      if (prevSecret === undefined) delete process.env['CLOUDINARY_API_SECRET'];
      else process.env['CLOUDINARY_API_SECRET'] = prevSecret;
    }
  });

  it('returns 404 for another student without reading the private job state', async () => {
    const app = express();
    let reads = 0;
    const queue = {
      getJob: async () => ({
        id: 'job1', data: { userId: studentA }, progress: 45,
        getState: async () => { reads++; return 'active'; },
      }),
    };
    app.get('/:jobId', (req, res) => {
      req.user = { userId: studentB, role: 'STUDENT' };
      return handleGetResumeStatus(req, res, { queue: queue as never });
    });
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>(resolve => server.once('listening', resolve));
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/job1`);
      assert.equal(response.status, 404);
      assert.equal(reads, 0);
    } finally {
      server.close();
    }
  });

  it('blocks a mismatched signed fallback and leaves transient provider errors retryable', async () => {
    const issued = issueSignedUploadIntent(studentA);
    const url = `https://res.cloudinary.com/${cloudName}/raw/upload/${issued.expectedPublicId}`;
    let calls = 0;
    setResumeFetchForTest(async (_url, options) => {
      calls++;
      assert.equal(options?.redirect, 'manual');
      assert.ok(options?.signal);
      return new Response(null, { status: 403 });
    });
    const otherId = issueSignedUploadIntent(studentB).expectedPublicId;
    await assert.rejects(downloadValidatedCloudinaryPdf(url, cloudName, undefined, otherId), /HTTP 403/);
    assert.equal(calls, 1);

    setResumeFetchForTest(async () => new Response(null, { status: 503 }));
    await assert.rejects(processResumeJob({
      id: 'temporary', attemptsMade: 0, updateProgress: async () => {},
      data: { userId: studentA, expectedPublicId: issued.expectedPublicId },
    }, {
      metadataInspector: async publicId => ({ publicId, secureUrl: url, bytes: 100, resourceType: 'raw' }),
      parseResume: async () => { throw new Error('Gemini must not be reached'); },
    }), error => error instanceof Error && !(error instanceof UnrecoverableError) && error.message.includes('503'));
  });
});
