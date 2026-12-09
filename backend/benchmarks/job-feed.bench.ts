/**
 * PHASE 2 AUDIT HARNESS: JOB-FEED REDIS CACHE OPTIMIZATION & POOL EMPIRICAL EVALUATION
 *
 * Benchmarks against real Express app, real Supabase PostgreSQL, and real Cloud Redis:
 * - Gzip payload size reduction (`jobs:all` compressed vs uncompressed HTTP JSON)
 * - No double compression check via raw `node:http` `Accept-Encoding: gzip` wire bytes
 * - Singleflight cache-miss storm coalescing (10 concurrent misses -> 1 DB query)
 * - Cache invalidation (`PATCH /api/jobs/:id`, `POST /api/eligibility/apply/:id`, `DELETE /api/jobs/:id`)
 *   and monotonic `jobs:epoch` bump
 * - 5 repeated Autocannon iterations (excluding warmups) at c=1 (5s) and c=10 (8s) across:
 *   1. Uncached DB (`?nocache=true`)
 *   2. Redis Cached — single connection (`poolSize = 1`)
 *   3. Redis Cached — persistent read pool (`poolSize = 4`)
 * - Live Redis outage fallback (`HTTP 200`, `source: "database"`, `dbFallbacks`)
 *
 * Zero Gemini calls. Zero production DB pollution.
 */

import 'dotenv/config';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { gunzipSync } from 'node:zlib';
import jwt from 'jsonwebtoken';
import autocannon from 'autocannon';

process.env['DISABLE_RATE_LIMIT'] = 'true';
process.env['ALLOW_CACHE_BYPASS'] = 'true';

import app from '../src/app.js';
import prisma from '../src/config/prismaClient.js';
import redisClient, {
  setRedisReadPoolSize,
  getRedisReadPoolSize,
  waitForRedisReadPoolReady,
  disconnectRedisReadPool,
} from '../src/config/redisClient.js';
import { resumeQueue, resumeQueueEvents, bullRedis } from '../src/config/bullmq.js';
import {
  JOB_CACHE_KEYS,
  resetJobCacheMetrics,
  getJobCacheMetrics,
  type JobCacheMetrics,
} from '../src/services/jobCache.service.js';

const RESULTS_DIR = path.resolve('benchmarks/results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const SEED_JOB_COUNT = 200;
const SEED_STUDENT_COUNT = 5;
const SEED_APP_COUNT = 500;
const REPEATS = 5;

interface AutocannonSummary {
  runIndex: number;
  mode: string;
  connections: number;
  durationSec: number;
  requestsTotal: number;
  total2xx: number;
  non2xx: number;
  errors: number;
  timeouts: number;
  reqPerSecMean: number;
  throughputBytesPerSecMean: number;
  latencyMs: {
    min: number;
    mean: number;
    p50: number;
    p95: number;
    p97_5: number;
    p99: number;
    max: number;
  };
  cacheMetricsDelta: {
    cacheHits: number;
    cacheMisses: number;
    singleflightCoalesced: number;
    dbFallbacks: number;
    staleFillPrevented: number;
  };
}

async function withHarnessRetry<T>(fn: () => Promise<T>, retries = 4): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw lastErr;
}

function diffMetrics(before: JobCacheMetrics, after: JobCacheMetrics) {
  return {
    cacheHits: after.cacheHits - before.cacheHits,
    cacheMisses: after.cacheMisses - before.cacheMisses,
    singleflightCoalesced: after.singleflightCoalesced - before.singleflightCoalesced,
    dbFallbacks: after.dbFallbacks - before.dbFallbacks,
    staleFillPrevented: after.staleFillPrevented - before.staleFillPrevented,
  };
}

function httpGetRaw(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function runAutocannon(
  opts: autocannon.Options,
  runIndex: number,
  mode: string,
): Promise<AutocannonSummary> {
  return new Promise((resolve, reject) => {
    const beforeMetrics = getJobCacheMetrics();
    const responseLatencies: number[] = [];
    const instance = autocannon(opts, (err, res) => {
      if (err) {
        reject(err);
        return;
      }
      setTimeout(() => {
        const afterMetrics = getJobCacheMetrics();
        responseLatencies.sort((a, b) => a - b);
        const p95 =
          responseLatencies.length > 0
            ? responseLatencies[
                Math.min(responseLatencies.length - 1, Math.floor(responseLatencies.length * 0.95))
              ]!
            : res.latency.p97_5;

        resolve({
          runIndex,
          mode,
          connections: opts.connections ?? 1,
          durationSec: Number(opts.duration ?? 5),
          requestsTotal: res.requests.total,
          total2xx: res['2xx'] ?? 0,
          non2xx: res.non2xx ?? 0,
          errors: res.errors ?? 0,
          timeouts: res.timeouts ?? 0,
          reqPerSecMean: Number(res.requests.average.toFixed(2)),
          throughputBytesPerSecMean: Number(res.throughput.average.toFixed(2)),
          latencyMs: {
            min: Number(res.latency.min.toFixed(2)),
            mean: Number(res.latency.average.toFixed(2)),
            p50: Number(res.latency.p50.toFixed(2)),
            p95: Number(p95.toFixed(2)),
            p97_5: Number(res.latency.p97_5.toFixed(2)),
            p99: Number(res.latency.p99.toFixed(2)),
            max: Number(res.latency.max.toFixed(2)),
          },
          cacheMetricsDelta: diffMetrics(beforeMetrics, afterMetrics),
        });
      }, 250);
    });

    instance.on('response', (_client, _statusCode, _resBytes, responseTime) => {
      responseLatencies.push(responseTime);
    });
  });
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Number(sorted[mid]!.toFixed(2));
  return Number((((sorted[mid - 1]! + sorted[mid]!) / 2)).toFixed(2));
}

function pctReduction(baseline: number, optimized: number): number {
  if (baseline <= 0) return 0;
  return Number((((baseline - optimized) / baseline) * 100).toFixed(2));
}

function aggregateRuns(runs: AutocannonSummary[]) {
  const avg = (fn: (r: AutocannonSummary) => number) =>
    Number((runs.reduce((s, r) => s + fn(r), 0) / Math.max(runs.length, 1)).toFixed(2));

  return {
    repeats: runs.length,
    medianOfMeansMs: median(runs.map((r) => r.latencyMs.mean)),
    medianOfP50Ms: median(runs.map((r) => r.latencyMs.p50)),
    medianOfP95Ms: median(runs.map((r) => r.latencyMs.p95)),
    medianOfP99Ms: median(runs.map((r) => r.latencyMs.p99)),
    medianReqPerSec: median(runs.map((r) => r.reqPerSecMean)),
    meanReqPerSec: avg((r) => r.reqPerSecMean),
    totalRequestsAcrossRuns: runs.reduce((s, r) => s + r.requestsTotal, 0),
    total2xxAcrossRuns: runs.reduce((s, r) => s + r.total2xx, 0),
    totalNon2xxAcrossRuns: runs.reduce((s, r) => s + r.non2xx, 0),
    totalErrorsAcrossRuns: runs.reduce((s, r) => s + r.errors, 0),
    totalTimeoutsAcrossRuns: runs.reduce((s, r) => s + r.timeouts, 0),
    totalCacheHits: runs.reduce((s, r) => s + r.cacheMetricsDelta.cacheHits, 0),
    totalCacheMisses: runs.reduce((s, r) => s + r.cacheMetricsDelta.cacheMisses, 0),
    totalSingleflightCoalesced: runs.reduce(
      (s, r) => s + r.cacheMetricsDelta.singleflightCoalesced,
      0,
    ),
    totalDbFallbacks: runs.reduce((s, r) => s + r.cacheMetricsDelta.dbFallbacks, 0),
    totalStaleFillPrevented: runs.reduce((s, r) => s + r.cacheMetricsDelta.staleFillPrevented, 0),
  };
}

function computeComparison(
  dbAgg: ReturnType<typeof aggregateRuns>,
  redisAgg: ReturnType<typeof aggregateRuns>,
) {
  return {
    medianP50ReductionPct: pctReduction(dbAgg.medianOfP50Ms, redisAgg.medianOfP50Ms),
    medianP95ReductionPct: pctReduction(dbAgg.medianOfP95Ms, redisAgg.medianOfP95Ms),
    medianP99ReductionPct: pctReduction(dbAgg.medianOfP99Ms, redisAgg.medianOfP99Ms),
    throughputMultiplierMedianReqPerSec: Number(
      (redisAgg.medianReqPerSec / Math.max(dbAgg.medianReqPerSec, 0.01)).toFixed(2),
    ),
    throughputIncreasePct: Number(
      (
        ((redisAgg.medianReqPerSec - dbAgg.medianReqPerSec) /
          Math.max(dbAgg.medianReqPerSec, 0.01)) *
        100
      ).toFixed(2),
    ),
  };
}

async function run() {
  const secret = process.env['JWT_SECRET'];
  if (!secret) throw new Error('JWT_SECRET missing');

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/api`;
  const initialConfiguredPoolSize = getRedisReadPoolSize();
  const suffix = Date.now();

  try {
    await prisma.user.deleteMany({ where: { email: { startsWith: '__audit_' } } });
    if (redisClient.status !== 'ready') await withHarnessRetry(() => redisClient.ping());
    await setRedisReadPoolSize(1);
    resetJobCacheMetrics();

    // 1. Seed isolated 200 jobs (180 active) + 5 students + 500 applications
    const recruiter = await prisma.user.create({
      data: {
        email: `__audit_p2_rec_${suffix}@careernest.invalid`,
        role: 'RECRUITER',
        recruiterProfile: {
          create: { companyName: 'Audit Phase2 Corp', designation: 'Hiring Lead' },
        },
      },
    });
    const recruiterToken = jwt.sign({ userId: recruiter.id, role: 'RECRUITER' }, secret, {
      expiresIn: '30m',
    });

    const now = Date.now();
    await prisma.job.createMany({
      data: Array.from({ length: SEED_JOB_COUNT }, (_, i) => ({
        recruiterId: recruiter.id,
        title: `__audit_p2_job_${suffix}_${i}`,
        description:
          'Full stack engineering role requiring TypeScript, React, PostgreSQL, Redis, and Node.js.',
        requiredSkills: ['typescript', 'react', 'postgresql', 'redis', 'node.js'],
        minCgpa: 7.0,
        minExperience: 0,
        isActive: i < 180,
        createdAt: new Date(now - i * 60_000),
      })),
    });

    const seededJobs = await prisma.job.findMany({
      where: { recruiterId: recruiter.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const createdJobIds = seededJobs.map((j) => j.id);
    const sampleActiveJobId = createdJobIds[0]!;
    const sampleDeleteJobId = createdJobIds[createdJobIds.length - 1]!;

    const studentProfileIds: string[] = [];
    let primaryStudentUserId = '';
    for (let s = 0; s < SEED_STUDENT_COUNT; s++) {
      const stu = await prisma.user.create({
        data: {
          email: `__audit_p2_stu_${suffix}_${s}@careernest.invalid`,
          role: 'STUDENT',
          studentProfile: {
            create: {
              firstName: 'Audit',
              lastName: `P2Student${s}`,
              college: 'IIIT Agartala',
              cgpa: 8.6,
              experienceYears: 1,
              resumeUrl: `https://res.cloudinary.com/demo/raw/upload/careernest_resumes/resume_audit_${s}.pdf`,
              parsedSkills: ['typescript', 'react', 'postgresql', 'redis', 'node.js'],
            },
          },
        },
        include: { studentProfile: { select: { id: true } } },
      });
      if (s === 0) primaryStudentUserId = stu.id;
      if (stu.studentProfile) studentProfileIds.push(stu.studentProfile.id);
    }
    const studentToken = jwt.sign({ userId: primaryStudentUserId, role: 'STUDENT' }, secret, {
      expiresIn: '30m',
    });

    const appRows: { studentId: string; jobId: string; matchScore: number }[] = [];
    for (let i = 0; i < SEED_APP_COUNT && i < createdJobIds.length * studentProfileIds.length; i++) {
      const studentId = studentProfileIds[i % studentProfileIds.length]!;
      const jobId = createdJobIds[Math.floor(i / studentProfileIds.length)]!;
      appRows.push({ studentId, jobId, matchScore: 80 + (i % 20) });
    }
    await prisma.application.createMany({ data: appRows, skipDuplicates: true });

    // 2. Verify cache priming, gzip payload sizes, raw wire no-double-compression, & invalidation
    await withHarnessRetry(() =>
      redisClient.del(JOB_CACHE_KEYS.allJobs, JOB_CACHE_KEYS.allJobsEpoch),
    );
    resetJobCacheMetrics();

    const dbRes = await httpGetRaw(`${baseUrl}/jobs?nocache=true`, {
      Authorization: `Bearer ${studentToken}`,
      'Accept-Encoding': 'identity',
    });
    const dbJson = JSON.parse(dbRes.body.toString('utf8')) as {
      source: string;
      data: Record<string, unknown>[];
    };

    const primeRes = await httpGetRaw(`${baseUrl}/jobs`, {
      Authorization: `Bearer ${studentToken}`,
      'Accept-Encoding': 'identity',
    });
    const primeJson = JSON.parse(primeRes.body.toString('utf8')) as {
      source: string;
      data: Record<string, unknown>[];
    };

    const warmPlainRes = await httpGetRaw(`${baseUrl}/jobs`, {
      Authorization: `Bearer ${studentToken}`,
      'Accept-Encoding': 'identity',
    });
    const warmPlainJson = JSON.parse(warmPlainRes.body.toString('utf8')) as {
      source: string;
      data: Record<string, unknown>[];
    };

    const warmGzipRes = await httpGetRaw(`${baseUrl}/jobs`, {
      Authorization: `Bearer ${studentToken}`,
      'Accept-Encoding': 'gzip',
    });
    const warmGzipUnzipped = JSON.parse(gunzipSync(warmGzipRes.body).toString('utf8')) as {
      source: string;
      data: Record<string, unknown>[];
    };

    const redisCompressedBuf = await withHarnessRetry(() =>
      redisClient.getBuffer(JOB_CACHE_KEYS.allJobs),
    );
    const compressedBytes = redisCompressedBuf?.length ?? 0;
    const uncompressedBytes = warmPlainRes.body.length;
    const compressionReductionPct = pctReduction(uncompressedBytes, compressedBytes);

    const shapeAndParityMatches =
      dbJson.data.length === warmPlainJson.data.length &&
      warmPlainJson.data.length === warmGzipUnzipped.data.length &&
      JSON.stringify(Object.keys(dbJson.data[0] ?? {}).sort()) ===
        JSON.stringify(Object.keys(warmPlainJson.data[0] ?? {}).sort()) &&
      JSON.stringify(dbJson.data[0]) === JSON.stringify(warmPlainJson.data[0]) &&
      JSON.stringify(warmPlainJson.data[0]) === JSON.stringify(warmGzipUnzipped.data[0]);

    // Invalidation checks
    const epochStart = Number(
      (await withHarnessRetry(() => redisClient.get(JOB_CACHE_KEYS.allJobsEpoch))) ?? '0',
    );
    await fetch(`${baseUrl}/jobs/${sampleActiveJobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${recruiterToken}` },
      body: JSON.stringify({ title: `__audit_p2_job_${suffix}_0_updated` }),
    });
    const existsAfterPatch = await withHarnessRetry(() =>
      redisClient.exists(JOB_CACHE_KEYS.allJobs),
    );
    const epochAfterPatch = Number(
      (await withHarnessRetry(() => redisClient.get(JOB_CACHE_KEYS.allJobsEpoch))) ?? '0',
    );

    await fetch(`${baseUrl}/jobs`, { headers: { Authorization: `Bearer ${studentToken}` } });
    const unappliedActiveJobId = createdJobIds[175]!;
    const applyRes = await fetch(`${baseUrl}/eligibility/apply/${unappliedActiveJobId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    const existsAfterApply = await withHarnessRetry(() =>
      redisClient.exists(JOB_CACHE_KEYS.allJobs),
    );
    const epochAfterApply = Number(
      (await withHarnessRetry(() => redisClient.get(JOB_CACHE_KEYS.allJobsEpoch))) ?? '0',
    );

    await fetch(`${baseUrl}/jobs`, { headers: { Authorization: `Bearer ${studentToken}` } });
    const deleteRes = await fetch(`${baseUrl}/jobs/${sampleDeleteJobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${recruiterToken}` },
    });
    const existsAfterDelete = await withHarnessRetry(() =>
      redisClient.exists(JOB_CACHE_KEYS.allJobs),
    );
    const epochAfterDelete = Number(
      (await withHarnessRetry(() => redisClient.get(JOB_CACHE_KEYS.allJobsEpoch))) ?? '0',
    );

    // 3. Singleflight cache-miss storm test (10 parallel cold misses)
    await withHarnessRetry(() => redisClient.del(JOB_CACHE_KEYS.allJobs));
    resetJobCacheMetrics();
    const stormResponses = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${baseUrl}/jobs`, { headers: { Authorization: `Bearer ${studentToken}` } }),
      ),
    );
    const stormMetrics = getJobCacheMetrics();
    const stormAll200 = stormResponses.every((r) => r.status === 200);

    // 4. Warmup both DB & PoolSize=1/PoolSize=4 before 5 repeated timed runs
    await setRedisReadPoolSize(4);
    await waitForRedisReadPoolReady(12_000);
    await setRedisReadPoolSize(1);
    await fetch(`${baseUrl}/jobs?nocache=true`, { headers: { Authorization: `Bearer ${studentToken}` } });
    await fetch(`${baseUrl}/jobs`, { headers: { Authorization: `Bearer ${studentToken}` } });
    const preBenchWarmCheck = (await (
      await fetch(`${baseUrl}/jobs`, { headers: { Authorization: `Bearer ${studentToken}` } })
    ).json()) as { source: string; data: unknown[] };

    // 5. 5x Repeated Benchmarks at c=1 (5s) and c=10 (8s), alternating DB, Redis pool=1, Redis pool=4
    const c1DbRuns: AutocannonSummary[] = [];
    const c1Pool1Runs: AutocannonSummary[] = [];
    const c1Pool4Runs: AutocannonSummary[] = [];

    for (let r = 1; r <= REPEATS; r++) {
      c1DbRuns.push(
        await runAutocannon(
          {
            url: `${baseUrl}/jobs?nocache=true`,
            connections: 1,
            duration: 5,
            headers: { Authorization: `Bearer ${studentToken}` },
          },
          r,
          'db_uncached',
        ),
      );

      await setRedisReadPoolSize(1);
      c1Pool1Runs.push(
        await runAutocannon(
          {
            url: `${baseUrl}/jobs`,
            connections: 1,
            duration: 5,
            headers: { Authorization: `Bearer ${studentToken}` },
          },
          r,
          'redis_pool1',
        ),
      );

      await setRedisReadPoolSize(4);
      await waitForRedisReadPoolReady(12_000);
      c1Pool4Runs.push(
        await runAutocannon(
          {
            url: `${baseUrl}/jobs`,
            connections: 1,
            duration: 5,
            headers: { Authorization: `Bearer ${studentToken}` },
          },
          r,
          'redis_pool4',
        ),
      );
    }

    const c10DbRuns: AutocannonSummary[] = [];
    const c10Pool1Runs: AutocannonSummary[] = [];
    const c10Pool4Runs: AutocannonSummary[] = [];

    for (let r = 1; r <= REPEATS; r++) {
      c10DbRuns.push(
        await runAutocannon(
          {
            url: `${baseUrl}/jobs?nocache=true`,
            connections: 10,
            duration: 8,
            headers: { Authorization: `Bearer ${studentToken}` },
          },
          r,
          'db_uncached',
        ),
      );

      await setRedisReadPoolSize(1);
      c10Pool1Runs.push(
        await runAutocannon(
          {
            url: `${baseUrl}/jobs`,
            connections: 10,
            duration: 8,
            headers: { Authorization: `Bearer ${studentToken}` },
          },
          r,
          'redis_pool1',
        ),
      );

      await setRedisReadPoolSize(4);
      await waitForRedisReadPoolReady(12_000);
      c10Pool4Runs.push(
        await runAutocannon(
          {
            url: `${baseUrl}/jobs`,
            connections: 10,
            duration: 8,
            headers: { Authorization: `Bearer ${studentToken}` },
          },
          r,
          'redis_pool4',
        ),
      );
    }

    // 6. Live Redis Outage Fallback verification
    resetJobCacheMetrics();
    disconnectRedisReadPool();
    redisClient.disconnect(false);
    const outageStart = performance.now();
    const outageRes = await fetch(`${baseUrl}/jobs`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    const outageLatencyMs = Number((performance.now() - outageStart).toFixed(2));
    const outageJson = (await outageRes.json()) as { source: string; data: unknown[] };
    const outageMetrics = getJobCacheMetrics();

    await redisClient.connect().catch(() => {});

    const c1DbAgg = aggregateRuns(c1DbRuns);
    const c1Pool1Agg = aggregateRuns(c1Pool1Runs);
    const c1Pool4Agg = aggregateRuns(c1Pool4Runs);

    const c10DbAgg = aggregateRuns(c10DbRuns);
    const c10Pool1Agg = aggregateRuns(c10Pool1Runs);
    const c10Pool4Agg = aggregateRuns(c10Pool4Runs);

    const output = {
      auditTimestamp: new Date().toISOString(),
      environment: {
        os: `${os.platform()} ${os.release()}`,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        cpuCores: os.cpus().length,
        nodeVersion: process.version,
        databaseTarget: 'Remote Supabase PostgreSQL (WAN TLS Pooler)',
        redisTarget: 'Remote Cloud Redis (WAN TLS)',
        defaultPoolSizeAtStart: initialConfiguredPoolSize,
      },
      datasetAndPayload: {
        seededJobs: SEED_JOB_COUNT,
        activeJobsReturnedInFeed: warmPlainJson.data.length,
        seededApplications: SEED_APP_COUNT,
        uncompressedResponseBytes: uncompressedBytes,
        compressedRedisPayloadBytes: compressedBytes,
        compressionReductionPct,
        gzipHeaderWireBytes: warmGzipRes.body.length,
        gzipSinglePassDecompressOk: warmGzipUnzipped.data.length === warmPlainJson.data.length,
        contentEncodingForGzipClient: warmGzipRes.headers['content-encoding'] ?? null,
        contentEncodingForPlainClient: warmPlainRes.headers['content-encoding'] ?? null,
        varyHeader: warmPlainRes.headers['vary'] ?? null,
      },
      correctnessAndInvalidation: {
        dbSource: dbJson.source,
        primeSource: primeJson.source,
        warmPlainSource: warmPlainJson.source,
        warmGzipSource: warmGzipUnzipped.source,
        shapeAndParityMatches,
        epochs: {
          start: epochStart,
          afterPatch: epochAfterPatch,
          afterApply: epochAfterApply,
          afterDelete: epochAfterDelete,
        },
        invalidatedOnPatch: existsAfterPatch === 0 && epochAfterPatch > epochStart,
        applyStatus: applyRes.status,
        invalidatedOnApply: existsAfterApply === 0 && epochAfterApply > epochAfterPatch,
        deleteStatus: deleteRes.status,
        invalidatedOnDelete: existsAfterDelete === 0 && epochAfterDelete > epochAfterApply,
        singleflightStorm10Concurrent: {
          allHttp200: stormAll200,
          metrics: stormMetrics,
        },
        redisOutageFallback: {
          httpStatus: outageRes.status,
          source: outageJson.source,
          itemCount: outageJson.data.length,
          latencyMs: outageLatencyMs,
          dbFallbacksCount: outageMetrics.dbFallbacks,
        },
      },
      benchmarks: {
        preBenchWarmSource: preBenchWarmCheck.source,
        repeatsPerMode: REPEATS,
        concurrency1: {
          durationSecPerRun: 5,
          dbRuns: c1DbRuns,
          pool1Runs: c1Pool1Runs,
          pool4Runs: c1Pool4Runs,
          dbAggregate: c1DbAgg,
          pool1Aggregate: c1Pool1Agg,
          pool4Aggregate: c1Pool4Agg,
          pool1VsDb: computeComparison(c1DbAgg, c1Pool1Agg),
          pool4VsDb: computeComparison(c1DbAgg, c1Pool4Agg),
        },
        concurrency10: {
          durationSecPerRun: 8,
          dbRuns: c10DbRuns,
          pool1Runs: c10Pool1Runs,
          pool4Runs: c10Pool4Runs,
          dbAggregate: c10DbAgg,
          pool1Aggregate: c10Pool1Agg,
          pool4Aggregate: c10Pool4Agg,
          pool1VsDb: computeComparison(c10DbAgg, c10Pool1Agg),
          pool4VsDb: computeComparison(c10DbAgg, c10Pool4Agg),
        },
      },
    };

    const outPath = path.join(RESULTS_DIR, 'phase2-jobfeed-perf-results.json');
    fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
    console.log(JSON.stringify(output, null, 2));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));

    try {
      await prisma.user.deleteMany({ where: { email: { startsWith: '__audit_' } } });
      if (redisClient.status === 'ready') {
        await withHarnessRetry(() =>
          redisClient.del(JOB_CACHE_KEYS.allJobs, JOB_CACHE_KEYS.allJobsEpoch),
        );
      }
    } catch {}

    disconnectRedisReadPool();
    await resumeQueueEvents.close().catch(() => {});
    await resumeQueue.close().catch(() => {});
    await bullRedis.quit().catch(() => {});
    try {
      redisClient.disconnect();
    } catch {}
    await prisma.$disconnect().catch(() => {});
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Phase 2 benchmark failed:', err);
    process.exit(1);
  });
