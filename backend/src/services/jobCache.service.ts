/**
 * @file jobCache.service.ts
 * @description Shared Gzip-Compressed Redis Cache-Aside Service for Active Job Postings.
 *
 * Optimizations & Correctness Guarantees:
 * - Gzip-compressed serialized JSON stored under `jobs:all` (`~7–8x` smaller over TLS).
 * - Zero redundant `JSON.parse()` + `res.json()` stringify on `GET /api/jobs` cache hits;
 *   returns prebuilt UTF-8 JSON Buffer or raw gzip Buffer depending on `Accept-Encoding`.
 * - Singleflight DB-miss lock collapses concurrent misses into 1 Postgres query.
 * - Monotonic cache epoch (`jobs:epoch`) + Lua conditional fill prevents stale DB overwrites
 *   when jobs are created/updated/deleted/applied mid-refill.
 * - Automatic fail-open fallback to PostgreSQL on Redis errors or timeouts.
 */

import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import type { Prisma } from '@prisma/client';
import prisma from '../config/prismaClient.js';
import redisClient, { getRedisReadClient } from '../config/redisClient.js';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export const JOB_CACHE_KEYS = {
  allJobs: 'jobs:all',
  allJobsEpoch: 'jobs:epoch',
  singleJob: (id: string) => `job:${id}`,
} as const;

export const JOB_CACHE_TTL = {
  allJobs: 3_600,    // 1 hour
  singleJob: 86_400, // 24 hours
} as const;

export const ACTIVE_JOBS_INCLUDE = {
  recruiter: {
    select: {
      recruiterProfile: {
        select: { companyName: true, designation: true },
      },
    },
  },
  _count: {
    select: { applications: true },
  },
} satisfies Prisma.JobInclude;

export type CachedJobRecord = Prisma.JobGetPayload<{
  include: typeof ACTIVE_JOBS_INCLUDE;
}>;

export interface JobCacheMetrics {
  cacheHits: number;
  cacheMisses: number;
  singleflightCoalesced: number;
  dbFallbacks: number;
  staleFillPrevented: number;
  lastCompressedPayloadBytes: number;
  lastUncompressedPayloadBytes: number;
}

const metrics: JobCacheMetrics = {
  cacheHits: 0,
  cacheMisses: 0,
  singleflightCoalesced: 0,
  dbFallbacks: 0,
  staleFillPrevented: 0,
  lastCompressedPayloadBytes: 0,
  lastUncompressedPayloadBytes: 0,
};

export function resetJobCacheMetrics(): void {
  metrics.cacheHits = 0;
  metrics.cacheMisses = 0;
  metrics.singleflightCoalesced = 0;
  metrics.dbFallbacks = 0;
  metrics.staleFillPrevented = 0;
  metrics.lastCompressedPayloadBytes = 0;
  metrics.lastUncompressedPayloadBytes = 0;
}

export function getJobCacheMetrics(): JobCacheMetrics {
  return { ...metrics };
}

const CONDITIONAL_SETEX_LUA = `
local cur = redis.call('GET', KEYS[2])
if cur == false then
  cur = '0'
  redis.call('SET', KEYS[2], '0')
end
if cur == ARGV[3] then
  redis.call('SETEX', KEYS[1], tonumber(ARGV[1]), ARGV[2])
  return 1
end
return 0
`;

// Monotonic per-process epoch + singleflight promise for active-feed DB misses
let localCacheEpoch = 0;
let inFlightDbRefill: Promise<{
  jobs: CachedJobRecord[];
  cacheGzipBuf: Buffer;
  dbJsonBuf: Buffer;
}> | null = null;

let activeStoreOverride: JobCacheStoreOverride | null = null;
let activeDbFetcherOverride: (() => Promise<CachedJobRecord[]>) | null = null;

export interface JobCacheStoreOverride {
  status: string;
  get: (key: string) => Promise<string | null>;
  getBuffer: (key: string) => Promise<Buffer | null>;
  setex: (key: string, ttlSeconds: number, value: string | Buffer) => Promise<unknown>;
  del: (...keys: string[]) => Promise<unknown>;
  eval: (script: string, numKeys: number, ...args: (string | Buffer)[]) => Promise<unknown>;
  multi: () => {
    incr: (key: string) => unknown;
    del: (...keys: string[]) => unknown;
    exec: () => Promise<unknown>;
  };
}

/**
 * Registers or clears an in-memory Redis override strictly for unit tests.
 */
export function setJobCacheStoreForTest(store: JobCacheStoreOverride | null): void {
  activeStoreOverride = store;
  localCacheEpoch = 0;
  inFlightDbRefill = null;
}

/**
 * Registers or clears a database job-feed fetcher override strictly for unit tests.
 */
export function setJobCacheDbFetcherForTest(
  fetcher: (() => Promise<CachedJobRecord[]>) | null,
): void {
  activeDbFetcherOverride = fetcher;
}

function getReadClient(): JobCacheStoreOverride | ReturnType<typeof getRedisReadClient> {
  return activeStoreOverride ?? getRedisReadClient();
}

function getWriteClient(): JobCacheStoreOverride | typeof redisClient {
  return activeStoreOverride ?? redisClient;
}

function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/**
 * Safely fetches a string value from Redis without throwing when Redis is unreachable.
 */
export async function safeRedisGet(key: string): Promise<string | null> {
  try {
    return await getReadClient().get(key);
  } catch (error) {
    console.error(`[Redis] GET failed for "${key}" — falling back to PostgreSQL:`, error);
    return null;
  }
}

/**
 * Safely fetches raw Buffer bytes (used for compressed cache payloads) without throwing.
 */
async function safeRedisGetBuffer(key: string): Promise<{ buffer: Buffer | null; errored: boolean }> {
  try {
    const client = getReadClient();
    if (client.status === 'end' || client.status === 'close') {
      metrics.dbFallbacks += 1;
      return { buffer: null, errored: true };
    }
    const buf = await client.getBuffer(key);
    return { buffer: buf, errored: false };
  } catch (error) {
    metrics.dbFallbacks += 1;
    console.error(`[Redis] GETBUFFER failed for "${key}" — falling back to PostgreSQL:`, error);
    return { buffer: null, errored: true };
  }
}

/**
 * Safely stores a string or binary Buffer in Redis with an expiration TTL in seconds.
 */
export async function safeRedisSetex(
  key: string,
  ttlSeconds: number,
  value: string | Buffer,
): Promise<void> {
  try {
    await getWriteClient().setex(key, ttlSeconds, value);
  } catch (error) {
    console.error(`[Redis] SETEX failed for "${key}" (non-fatal):`, error);
  }
}

/**
 * Safely deletes one or more Redis keys in a single round-trip.
 */
export async function safeRedisDel(...keys: string[]): Promise<void> {
  const validKeys = keys.filter((k) => k.length > 0);
  if (validKeys.length === 0) return;

  try {
    await getWriteClient().del(...validKeys);
    console.log(`[Redis] Evicted stale cache key(s): ${validKeys.join(', ')}`);
  } catch (error) {
    console.error(`[Redis] DEL failed for "${validKeys.join(', ')}" (non-fatal):`, error);
  }
}

/**
 * Queries PostgreSQL directly for active jobs ordered newest-first.
 * Uses the composite index `jobs_isActive_createdAt_idx` (`isActive, createdAt DESC`).
 */
export async function fetchActiveJobsFromDb(): Promise<CachedJobRecord[]> {
  if (activeDbFetcherOverride) {
    return activeDbFetcherOverride();
  }
  return prisma.job.findMany({
    where: { isActive: true },
    orderBy: { createdAt: 'desc' },
    include: ACTIVE_JOBS_INCLUDE,
  });
}

async function decodeCachedEnvelopeBuffer(cachedBuf: Buffer): Promise<{
  plainEnvelopeBuf: Buffer;
  gzipEnvelopeBuf: Buffer | null;
}> {
  if (isGzipBuffer(cachedBuf)) {
    const plainBuf = await gunzipAsync(cachedBuf);
    // Support legacy array JSON `[...]` cleanly if stored externally
    if (plainBuf[0] === 0x5b /* '[' */) {
      const wrapped = Buffer.concat([
        Buffer.from('{"success":true,"source":"cache","data":', 'utf8'),
        plainBuf,
        Buffer.from('}', 'utf8'),
      ]);
      return { plainEnvelopeBuf: wrapped, gzipEnvelopeBuf: null };
    }
    return { plainEnvelopeBuf: plainBuf, gzipEnvelopeBuf: cachedBuf };
  }

  if (cachedBuf[0] === 0x5b /* '[' */) {
    const wrapped = Buffer.concat([
      Buffer.from('{"success":true,"source":"cache","data":', 'utf8'),
      cachedBuf,
      Buffer.from('}', 'utf8'),
    ]);
    return { plainEnvelopeBuf: wrapped, gzipEnvelopeBuf: null };
  }

  return { plainEnvelopeBuf: cachedBuf, gzipEnvelopeBuf: null };
}

async function refillActiveJobsSingleflight(skipRedisWrite: boolean): Promise<{
  jobs: CachedJobRecord[];
  cacheGzipBuf: Buffer;
  dbJsonBuf: Buffer;
}> {
  const startLocalEpoch = localCacheEpoch;
  const writer = getWriteClient();
  let capturedRedisEpoch: string | null = null;
  if (!skipRedisWrite) {
    try {
      if (writer.status !== 'end' && writer.status !== 'close') {
        capturedRedisEpoch = (await writer.get(JOB_CACHE_KEYS.allJobsEpoch)) ?? '0';
      }
    } catch {
      capturedRedisEpoch = null;
    }
  }

  const jobs = await fetchActiveJobsFromDb();
  const dataJson = JSON.stringify(jobs);
  const cacheJsonBuf = Buffer.from(`{"success":true,"source":"cache","data":${dataJson}}`, 'utf8');
  const dbJsonBuf = Buffer.from(`{"success":true,"source":"database","data":${dataJson}}`, 'utf8');
  const cacheGzipBuf = await gzipAsync(cacheJsonBuf);

  metrics.lastUncompressedPayloadBytes = cacheJsonBuf.length;
  metrics.lastCompressedPayloadBytes = cacheGzipBuf.length;

  if (!skipRedisWrite && capturedRedisEpoch !== null) {
    if (localCacheEpoch !== startLocalEpoch) {
      metrics.staleFillPrevented += 1;
    } else {
      try {
        const stored = await writer.eval(
          CONDITIONAL_SETEX_LUA,
          2,
          JOB_CACHE_KEYS.allJobs,
          JOB_CACHE_KEYS.allJobsEpoch,
          String(JOB_CACHE_TTL.allJobs),
          cacheGzipBuf,
          capturedRedisEpoch,
        );
        if (stored === 0) {
          metrics.staleFillPrevented += 1;
        }
      } catch (error) {
        console.error('[Redis] Conditional cache fill failed (non-fatal):', error);
      }
    }
  }

  return { jobs, cacheGzipBuf, dbJsonBuf };
}

async function runSingleflightRefill(skipRedisWrite: boolean) {
  if (inFlightDbRefill) {
    metrics.singleflightCoalesced += 1;
    return inFlightDbRefill;
  }

  const promise = refillActiveJobsSingleflight(skipRedisWrite);
  inFlightDbRefill = promise;
  try {
    return await promise;
  } finally {
    if (inFlightDbRefill === promise) {
      inFlightDbRefill = null;
    }
  }
}

export interface SerializedJobsHttpResult {
  source: 'cache' | 'database';
  bodyBuffer: Buffer;
  contentEncoding: 'gzip' | null;
}

/**
 * Fast-path HTTP endpoint helper for `GET /api/jobs`:
 * - Zero `JSON.parse` / re-stringify on Redis hits.
 * - Serves pre-compressed gzip Buffer directly when client accepts `gzip`, or gunzips once
 *   in native zlib for uncompressed clients (zero double compression).
 */
export async function getActiveJobsHttpResponse(params: {
  bypassCache?: boolean;
  acceptsGzip?: boolean;
}): Promise<SerializedJobsHttpResult> {
  const bypassCache = Boolean(params.bypassCache);
  const acceptsGzip = Boolean(params.acceptsGzip);

  if (bypassCache) {
    const jobs = await fetchActiveJobsFromDb();
    const dbJsonBuf = Buffer.from(
      JSON.stringify({ success: true, source: 'database', data: jobs }),
      'utf8',
    );
    if (acceptsGzip) {
      return {
        source: 'database',
        bodyBuffer: await gzipAsync(dbJsonBuf),
        contentEncoding: 'gzip',
      };
    }
    return { source: 'database', bodyBuffer: dbJsonBuf, contentEncoding: null };
  }

  const { buffer: cachedBuf, errored } = await safeRedisGetBuffer(JOB_CACHE_KEYS.allJobs);
  if (cachedBuf !== null) {
    try {
      metrics.cacheHits += 1;
      metrics.lastCompressedPayloadBytes = cachedBuf.length;

      if (acceptsGzip && isGzipBuffer(cachedBuf)) {
        return {
          source: 'cache',
          bodyBuffer: cachedBuf,
          contentEncoding: 'gzip',
        };
      }

      const { plainEnvelopeBuf, gzipEnvelopeBuf } = await decodeCachedEnvelopeBuffer(cachedBuf);
      metrics.lastUncompressedPayloadBytes = plainEnvelopeBuf.length;

      if (acceptsGzip) {
        return {
          source: 'cache',
          bodyBuffer: gzipEnvelopeBuf ?? (await gzipAsync(plainEnvelopeBuf)),
          contentEncoding: 'gzip',
        };
      }

      return {
        source: 'cache',
        bodyBuffer: plainEnvelopeBuf,
        contentEncoding: null,
      };
    } catch (decodeErr) {
      console.error('[Redis] Corrupt payload in jobs:all — evicting and querying DB:', decodeErr);
      metrics.cacheHits = Math.max(0, metrics.cacheHits - 1);
      await safeRedisDel(JOB_CACHE_KEYS.allJobs);
    }
  }

  if (!errored) {
    metrics.cacheMisses += 1;
  }

  const refilled = await runSingleflightRefill(errored);
  if (acceptsGzip) {
    return {
      source: 'database',
      bodyBuffer: await gzipAsync(refilled.dbJsonBuf),
      contentEncoding: 'gzip',
    };
  }
  return {
    source: 'database',
    bodyBuffer: refilled.dbJsonBuf,
    contentEncoding: null,
  };
}

/**
 * Retrieves active jobs as parsed JS objects (used by candidate matching & tests).
 */
export async function getActiveJobsWithCache(
  bypassCache = false,
): Promise<{ source: 'cache' | 'database'; jobs: CachedJobRecord[] }> {
  if (bypassCache) {
    const jobs = await fetchActiveJobsFromDb();
    return { source: 'database', jobs };
  }

  const { buffer: cachedBuf, errored } = await safeRedisGetBuffer(JOB_CACHE_KEYS.allJobs);
  if (cachedBuf !== null) {
    try {
      metrics.cacheHits += 1;
      metrics.lastCompressedPayloadBytes = cachedBuf.length;
      const { plainEnvelopeBuf } = await decodeCachedEnvelopeBuffer(cachedBuf);
      metrics.lastUncompressedPayloadBytes = plainEnvelopeBuf.length;
      const parsed = JSON.parse(plainEnvelopeBuf.toString('utf8')) as
        | { data?: CachedJobRecord[] }
        | CachedJobRecord[];
      const jobs = Array.isArray(parsed) ? parsed : (parsed.data ?? []);
      return { source: 'cache', jobs };
    } catch (parseError) {
      console.error('[Redis] Corrupt JSON in jobs:all — evicting and querying DB:', parseError);
      metrics.cacheHits = Math.max(0, metrics.cacheHits - 1);
      await safeRedisDel(JOB_CACHE_KEYS.allJobs);
    }
  }

  if (!errored) {
    metrics.cacheMisses += 1;
  }

  const refilled = await runSingleflightRefill(errored);
  return { source: 'database', jobs: refilled.jobs };
}

/**
 * Atomically bumps the cache epoch, clears any in-flight miss refill,
 * and deletes `jobs:all` (plus optional single-job key) in one Redis round-trip.
 */
export async function invalidateJobCaches(jobId?: string): Promise<void> {
  localCacheEpoch += 1;
  inFlightDbRefill = null;

  const keysToDelete: string[] = [JOB_CACHE_KEYS.allJobs];
  if (jobId) {
    keysToDelete.push(JOB_CACHE_KEYS.singleJob(jobId));
  }

  const writer = getWriteClient();
  try {
    if (writer.status === 'end' || writer.status === 'close') {
      return;
    }
    const tx = writer.multi();
    tx.incr(JOB_CACHE_KEYS.allJobsEpoch);
    tx.del(...keysToDelete);
    await tx.exec();
    console.log(`[Redis] Evicted stale cache key(s): ${keysToDelete.join(', ')}`);
  } catch (error) {
    console.error(`[Redis] DEL failed for "${keysToDelete.join(', ')}" (non-fatal):`, error);
  }
}
