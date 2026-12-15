/** Cache the complete job feed as gzip. The matcher needs rows, while HTTP can send the bytes directly. */
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import type { Prisma } from '@prisma/client';
import prisma from '../config/prismaClient.js';
import redisClient, { getRedisReadClient } from '../config/redisClient.js';

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export const JOB_CACHE_KEYS = {
  allJobs: 'jobs:all',
  allJobsEpoch: 'jobs:epoch',
  singleJob: (id: string) => `job:${id}`,
} as const;
export const JOB_CACHE_TTL = { allJobs: 3_600, singleJob: 86_400 } as const;
const { allJobs, allJobsEpoch } = JOB_CACHE_KEYS;

export const ACTIVE_JOBS_INCLUDE = {
  recruiter: {
    select: { recruiterProfile: { select: { companyName: true, designation: true } } },
  },
  _count: { select: { applications: true } },
} satisfies Prisma.JobInclude;

export type CachedJobRecord = Prisma.JobGetPayload<{ include: typeof ACTIVE_JOBS_INCLUDE }>;

export interface SerializedJobsHttpResult {
  source: 'cache' | 'database';
  bodyBuffer: Buffer;
  contentEncoding: 'gzip' | null;
}

const emptyMetrics = {
  cacheHits: 0,
  cacheMisses: 0,
  singleflightCoalesced: 0,
  dbFallbacks: 0,
  staleFillPrevented: 0,
  lastCompressedPayloadBytes: 0,
  lastUncompressedPayloadBytes: 0,
};
export type JobCacheMetrics = typeof emptyMetrics;
let metrics = { ...emptyMetrics };

export function resetJobCacheMetrics(): void {
  metrics = { ...emptyMetrics };
}

export function getJobCacheMetrics(): JobCacheMetrics {
  return { ...metrics };
}

function fetchActiveJobs(): Promise<CachedJobRecord[]> {
  if (dbOverride) return dbOverride();
  return prisma.job.findMany({
    where: { isActive: true },
    orderBy: { createdAt: 'desc' },
    include: ACTIVE_JOBS_INCLUDE,
  });
}

function isGzip(buffer: Buffer): boolean {
  return buffer[0] === 0x1f && buffer[1] === 0x8b;
}

async function plainEnvelope(buffer: Buffer): Promise<Buffer> {
  const plain = isGzip(buffer) ? await decompress(buffer) : buffer;
  // Older cache entries stored just the jobs array.
  if (plain[0] === '['.charCodeAt(0)) {
    return Buffer.concat([
      Buffer.from('{"success":true,"source":"cache","data":'),
      plain,
      Buffer.from('}'),
    ]);
  }
  if (plain[0] !== '{'.charCodeAt(0)) throw new Error('Invalid job feed envelope');
  return plain;
}

export async function getActiveJobsHttpResponse({
  bypassCache = false,
  acceptsGzip = false,
}: { bypassCache?: boolean; acceptsGzip?: boolean }): Promise<SerializedJobsHttpResult> {
  const contentEncoding = acceptsGzip ? 'gzip' : null;
  if (bypassCache) {
    const jobs = await fetchActiveJobs();
    const body = Buffer.from(JSON.stringify({ success: true, source: 'database', data: jobs }));
    return { source: 'database', bodyBuffer: acceptsGzip ? await compress(body) : body, contentEncoding };
  }

  const result = await readFeed(async buffer => {
    // The common path skips decompression, JSON parsing and re-compression.
    if (acceptsGzip && isGzip(buffer)) return buffer;
    const plain = await plainEnvelope(buffer);
    metrics.lastUncompressedPayloadBytes = plain.length;
    return acceptsGzip ? compress(plain) : plain;
  });
  if (result.source === 'cache') {
    return { source: 'cache', bodyBuffer: result.value, contentEncoding };
  }

  const refill = result.value;
  // Concurrent gzip clients share one compression of the database response.
  let bodyBuffer = refill.body;
  if (acceptsGzip) {
    refill.gzipBody ??= compress(refill.body);
    bodyBuffer = await refill.gzipBody;
  }
  return { source: 'database', bodyBuffer, contentEncoding };
}

export async function getActiveJobsWithCache(
  bypassCache = false,
): Promise<{ source: 'cache' | 'database'; jobs: CachedJobRecord[] }> {
  if (bypassCache) return { source: 'database', jobs: await fetchActiveJobs() };

  const result = await readFeed(async buffer => {
    const plain = await plainEnvelope(buffer);
    metrics.lastUncompressedPayloadBytes = plain.length;
    const { data } = JSON.parse(plain.toString()) as { data?: CachedJobRecord[] };
    if (!Array.isArray(data)) throw new Error('Missing jobs array');
    return data;
  });
  const jobs = result.source === 'cache' ? result.value : result.value.jobs;
  return { source: result.source, jobs };
}

// Both readers use the same miss, corruption and outage handling.
async function readFeed<T>(decode: (buffer: Buffer) => Promise<T>) {
  let buffer: Buffer | null = null;
  let unavailable = false;
  try {
    const client = storeOverride ?? getRedisReadClient();
    unavailable = client.status === 'end' || client.status === 'close';
    if (!unavailable) buffer = await client.getBuffer(allJobs);
  } catch (error) {
    unavailable = true;
    console.warn('[Redis] Job feed unavailable, using PostgreSQL.', error);
  }

  if (buffer) {
    try {
      const value = await decode(buffer);
      metrics.cacheHits++;
      metrics.lastCompressedPayloadBytes = buffer.length;
      return { source: 'cache' as const, value };
    } catch (error) {
      console.warn('[Redis] Discarding corrupt job feed.', error);
      await (storeOverride ?? redisClient).del(allJobs).catch(console.error);
    }
  }

  if (unavailable) metrics.dbFallbacks++;
  else metrics.cacheMisses++;
  return { source: 'database' as const, value: await sharedRefill(unavailable) };
}

interface FeedRefill {
  jobs: CachedJobRecord[];
  body: Buffer;
  gzipBody?: Promise<Buffer>;
}

let inFlightDbRefill: Promise<FeedRefill> | null = null;
let localCacheEpoch = 0;

// When several requests miss the cache together, they can wait for the same database query.
async function sharedRefill(skipRedis: boolean): Promise<FeedRefill> {
  if (inFlightDbRefill) {
    metrics.singleflightCoalesced++;
    return inFlightDbRefill;
  }

  const pending = refillFeed(skipRedis);
  inFlightDbRefill = pending;
  try {
    return await pending;
  } finally {
    // A mutation may have started a newer refill while this query was running.
    if (inFlightDbRefill === pending) inFlightDbRefill = null;
  }
}

// Redis checks the version and writes in one operation, even across multiple API instances.
const CONDITIONAL_SETEX_LUA = `
local epoch = redis.call('GET', KEYS[2])
if not epoch then
  epoch = '0'
  redis.call('SET', KEYS[2], epoch)
end
if epoch ~= ARGV[3] then return 0 end
redis.call('SETEX', KEYS[1], tonumber(ARGV[1]), ARGV[2])
return 1
`;

async function refillFeed(skipRedis: boolean): Promise<FeedRefill> {
  const writer = storeOverride ?? redisClient;
  const version = localCacheEpoch;
  let epoch: string | null = null;
  if (!skipRedis && writer.status !== 'end' && writer.status !== 'close') {
    try {
      epoch = (await writer.get(allJobsEpoch)) ?? '0';
    } catch (error) {
      console.warn('[Redis] Cannot verify feed version, skipping cache write.', error);
    }
  }

  const jobs = await fetchActiveJobs();
  const data = JSON.stringify(jobs);
  const body = Buffer.from(`{"success":true,"source":"database","data":${data}}`);
  if (epoch === null) return { jobs, body };

  const plain = Buffer.from(`{"success":true,"source":"cache","data":${data}}`);
  const compressed = await compress(plain);
  metrics.lastCompressedPayloadBytes = compressed.length;
  metrics.lastUncompressedPayloadBytes = plain.length;

  if (version !== localCacheEpoch) {
    metrics.staleFillPrevented++;
    return { jobs, body };
  }
  try {
    const stored = await writer.eval(
      CONDITIONAL_SETEX_LUA, 2, allJobs, allJobsEpoch,
      String(JOB_CACHE_TTL.allJobs), compressed, epoch,
    );
    if (stored === 0) metrics.staleFillPrevented++;
  } catch (error) {
    console.warn('[Redis] Failed to cache job feed.', error);
  }
  return { jobs, body };
}

export async function invalidateJobCaches(jobId?: string): Promise<void> {
  localCacheEpoch++;
  inFlightDbRefill = null;
  const writer = storeOverride ?? redisClient;
  if (writer.status === 'end' || writer.status === 'close') return;

  const keys: string[] = [allJobs];
  if (jobId) keys.push(JOB_CACHE_KEYS.singleJob(jobId));
  try {
    const tx = writer.multi();
    tx.incr(allJobsEpoch);
    tx.del(...keys);
    await tx.exec();
  } catch (error) {
    console.warn('[Redis] Failed to invalidate job caches.', error);
  }
}

export async function safeRedisGet(key: string): Promise<string | null> {
  try {
    return await (storeOverride ?? getRedisReadClient()).get(key);
  } catch (error) {
    console.warn('[Redis] Failed to read job details.', error);
    return null;
  }
}

export async function safeRedisSetex(key: string, ttl: number, value: string | Buffer): Promise<void> {
  try {
    await (storeOverride ?? redisClient).setex(key, ttl, value);
  } catch (error) {
    console.warn('[Redis] Failed to cache job details.', error);
  }
}

// Offline tests replace only the store and the database read.
let storeOverride: JobCacheStoreOverride | null = null;
let dbOverride: (() => Promise<CachedJobRecord[]>) | null = null;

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

export function setJobCacheStoreForTest(store: JobCacheStoreOverride | null): void {
  storeOverride = store;
  localCacheEpoch = 0;
  inFlightDbRefill = null;
}

export function setJobCacheDbFetcherForTest(
  fetcher: (() => Promise<CachedJobRecord[]>) | null,
): void {
  dbOverride = fetcher;
}
