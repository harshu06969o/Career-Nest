/**
 * Phase 2 Unit & Regression Tests for Gzip Job-Feed Cache, Express Compression Negotiation,
 * Singleflight Coalescing, Epoch Stale-Fill Protection, and Graceful DB Fallback.
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express, { type Request, type Response } from 'express';
import { request as httpRequest, createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync, gunzipSync } from 'node:zlib';

import redisClient, { disconnectRedisReadPool } from '../src/config/redisClient.js';
import {
  JOB_CACHE_KEYS,
  getActiveJobsHttpResponse,
  getActiveJobsWithCache,
  invalidateJobCaches,
  resetJobCacheMetrics,
  getJobCacheMetrics,
  setJobCacheStoreForTest,
  setJobCacheDbFetcherForTest,
  type CachedJobRecord,
  type JobCacheStoreOverride,
} from '../src/services/jobCache.service.js';
import { getAllJobs } from '../src/controllers/job.controller.js';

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

function makeMockJob(id: string, title: string): CachedJobRecord {
  return {
    id,
    recruiterId: 'rec_1',
    title,
    description:
      'Backend & Full-Stack role working with Node.js, TypeScript, PostgreSQL, Redis, and React at scale.',
    requiredSkills: ['typescript', 'node.js', 'postgresql', 'redis', 'react'],
    minCgpa: 7.0,
    minExperience: 1,
    isActive: true,
    createdAt: new Date('2026-12-08T12:00:00.000Z'),
    recruiter: {
      recruiterProfile: {
        companyName: 'CareerNest Labs',
        designation: 'Engineering Manager',
      },
    },
    _count: {
      applications: 3,
    },
  };
}

class InMemoryRedisStore implements JobCacheStoreOverride {
  public status = 'ready';
  public kv = new Map<string, Buffer>();
  public failReadsWith: Error | null = null;

  async get(key: string): Promise<string | null> {
    if (this.failReadsWith) throw this.failReadsWith;
    const val = this.kv.get(key);
    return val ? val.toString('utf8') : null;
  }

  async getBuffer(key: string): Promise<Buffer | null> {
    if (this.failReadsWith) throw this.failReadsWith;
    const val = this.kv.get(key);
    return val ? Buffer.from(val) : null;
  }

  async setex(key: string, _ttlSeconds: number, value: string | Buffer): Promise<string> {
    this.kv.set(key, Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value, 'utf8'));
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let deleted = 0;
    for (const k of keys) {
      if (this.kv.delete(k)) deleted += 1;
    }
    return deleted;
  }

  async eval(
    _script: string,
    _numKeys: number,
    key1: string | Buffer,
    key2: string | Buffer,
    _ttl: string | Buffer,
    payload: string | Buffer,
    expectedEpoch: string | Buffer,
  ): Promise<number> {
    const epochKey = key2.toString();
    const curBuf = this.kv.get(epochKey);
    const cur = curBuf ? curBuf.toString('utf8') : '0';
    if (!curBuf) {
      this.kv.set(epochKey, Buffer.from('0', 'utf8'));
    }
    if (cur === expectedEpoch.toString()) {
      this.kv.set(
        key1.toString(),
        Buffer.isBuffer(payload) ? Buffer.from(payload) : Buffer.from(payload, 'utf8'),
      );
      return 1;
    }
    return 0;
  }

  multi() {
    const ops: (() => void)[] = [];
    const self = this;
    return {
      incr(key: string) {
        ops.push(() => {
          const prev = Number(self.kv.get(key)?.toString('utf8') ?? '0') || 0;
          self.kv.set(key, Buffer.from(String(prev + 1), 'utf8'));
        });
        return this;
      },
      del(...keys: string[]) {
        ops.push(() => {
          for (const k of keys) self.kv.delete(k);
        });
        return this;
      },
      async exec() {
        for (const op of ops) op();
        return ops.map(() => [null, 'OK']);
      },
    };
  }
}

describe('Phase 2 Job-Feed Cache, Gzip Negotiation, Singleflight & Fallback', () => {
  let server: HttpServer;
  let baseUrl: string;
  let store: InMemoryRedisStore;
  let dbJobs: CachedJobRecord[];
  let dbFetchCount: number;

  before(async () => {
    disconnectRedisReadPool();
    redisClient.disconnect(false);

    const app = express();
    app.get('/api/jobs', (req: Request, res: Response) => {
      req.user = { userId: 'student_1', role: 'STUDENT' };
      return getAllJobs(req, res);
    });

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/api/jobs`;
  });

  after(async () => {
    setJobCacheStoreForTest(null);
    setJobCacheDbFetcherForTest(null);
    disconnectRedisReadPool();
    redisClient.disconnect(false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    store = new InMemoryRedisStore();
    dbFetchCount = 0;
    dbJobs = Array.from({ length: 20 }, (_, i) => makeMockJob(`job_${i}`, `Software Engineer ${i}`));
    resetJobCacheMetrics();
    setJobCacheStoreForTest(store);
    setJobCacheDbFetcherForTest(async () => {
      dbFetchCount += 1;
      return dbJobs;
    });
  });

  it('stores gzip payloads in Redis and serves equivalent plain JSON and gzip without double compression', async () => {
    // 1. Cold miss primes Redis with gzip bytes
    const missRes = await fetch(baseUrl, {
      headers: { 'Accept-Encoding': 'identity' },
    });
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers.get('content-encoding'), null);
    assert.equal(missRes.headers.get('vary'), 'Accept-Encoding');
    const missJson = (await missRes.json()) as { source: string; data: { id: string; title: string }[] };
    assert.equal(missJson.source, 'database');
    assert.equal(missJson.data.length, 20);
    assert.equal(dbFetchCount, 1);

    const rawCached = store.kv.get(JOB_CACHE_KEYS.allJobs);
    assert.ok(rawCached && rawCached.length > 0);
    assert.equal(rawCached[0], 0x1f);
    assert.equal(rawCached[1], 0x8b);

    const mAfterPrime = getJobCacheMetrics();
    assert.ok(mAfterPrime.lastCompressedPayloadBytes < mAfterPrime.lastUncompressedPayloadBytes);

    // 2. Warm cache hit for plain JSON client (Accept-Encoding: identity)
    const hitPlainRes = await fetch(baseUrl, {
      headers: { 'Accept-Encoding': 'identity' },
    });
    assert.equal(hitPlainRes.status, 200);
    assert.equal(hitPlainRes.headers.get('content-encoding'), null);
    assert.equal(hitPlainRes.headers.get('vary'), 'Accept-Encoding');
    const hitPlainJson = (await hitPlainRes.json()) as {
      source: string;
      data: { id: string; title: string }[];
    };
    assert.equal(hitPlainJson.source, 'cache');
    assert.deepEqual(hitPlainJson.data, missJson.data);
    assert.equal(dbFetchCount, 1);

    // 3. Warm cache hit for gzip-capable client (verify single-pass gunzip on raw HTTP wire bytes)
    const hitGzipRes = await httpGetRaw(baseUrl, { 'Accept-Encoding': 'gzip' });
    assert.equal(hitGzipRes.status, 200);
    assert.equal(hitGzipRes.headers['content-encoding'], 'gzip');
    assert.equal(hitGzipRes.headers['vary'], 'Accept-Encoding');
    const rawWireBytes = hitGzipRes.body;
    assert.deepEqual(rawWireBytes, rawCached);
    assert.equal(rawWireBytes[0], 0x1f);
    assert.equal(rawWireBytes[1], 0x8b);
    const singleDecompressed = JSON.parse(gunzipSync(rawWireBytes).toString('utf8')) as {
      source: string;
      data: { id: string; title: string }[];
    };
    assert.equal(singleDecompressed.source, 'cache');
    assert.deepEqual(singleDecompressed.data, missJson.data);
    assert.equal(dbFetchCount, 1);

    // 4. Typed helper parity (used by eligibility matcher)
    const typedRes = await getActiveJobsWithCache();
    assert.equal(typedRes.source, 'cache');
    assert.equal(typedRes.jobs.length, 20);
    assert.equal(typedRes.jobs[0]!.id, 'job_0');
  });

  it('decodes legacy uncompressed array entries and recovers from corrupted cache values', async () => {
    const sample = [makeMockJob('legacy_1', 'Legacy Role')];
    store.kv.set(JOB_CACHE_KEYS.allJobs, Buffer.from(JSON.stringify(sample), 'utf8'));

    const legacyHttp = await getActiveJobsHttpResponse({ acceptsGzip: false });
    assert.equal(legacyHttp.source, 'cache');
    const parsedLegacy = JSON.parse(legacyHttp.bodyBuffer.toString('utf8')) as {
      source: string;
      data: { id: string }[];
    };
    assert.equal(parsedLegacy.data[0]!.id, 'legacy_1');

    // Corrupt gzip payload -> auto-evict + fallback to DB without failing
    store.kv.set(JOB_CACHE_KEYS.allJobs, Buffer.from([0x1f, 0x8b, 0xff, 0x00, 0x13]));
    const recovered = await getActiveJobsHttpResponse({ acceptsGzip: false });
    assert.equal(recovered.source, 'database');
    assert.equal(dbFetchCount, 1);
    const parsedRecovered = JSON.parse(recovered.bodyBuffer.toString('utf8')) as {
      source: string;
      data: { id: string }[];
    };
    assert.equal(parsedRecovered.data.length, 20);
  });

  it('coalesces 10 concurrent cache misses via singleflight into 1 PostgreSQL query', async () => {
    setJobCacheDbFetcherForTest(async () => {
      dbFetchCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return dbJobs;
    });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => getActiveJobsHttpResponse({ acceptsGzip: false })),
    );

    assert.equal(dbFetchCount, 1);
    assert.equal(responses.length, 10);
    for (const r of responses) {
      const json = JSON.parse(r.bodyBuffer.toString('utf8')) as { data: unknown[] };
      assert.equal(json.data.length, 20);
    }

    const m = getJobCacheMetrics();
    assert.equal(m.singleflightCoalesced, 9);
  });

  it('blocks stale cache fills when Redis epoch advances or invalidateJobCaches runs mid-refill', async () => {
    const oldJobs = [makeMockJob('old_1', 'Stale Title')];
    const newJobs = [makeMockJob('new_1', 'Fresh Mutated Title')];
    let releaseSlowFetch!: () => void;
    const slowFetchGate = new Promise<void>((resolve) => {
      releaseSlowFetch = resolve;
    });

    let phase = 1;
    setJobCacheDbFetcherForTest(async () => {
      dbFetchCount += 1;
      if (phase === 1) {
        await slowFetchGate;
        return oldJobs;
      }
      return newJobs;
    });

    // Simulate cross-worker mutation incrementing jobs:epoch in Redis mid-refill
    const slowPromise = getActiveJobsHttpResponse({ acceptsGzip: false });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.multi().incr(JOB_CACHE_KEYS.allJobsEpoch).del(JOB_CACHE_KEYS.allJobs).exec();
    phase = 2;
    releaseSlowFetch();

    const firstResp = await slowPromise;
    assert.equal(firstResp.source, 'database');
    assert.equal(getJobCacheMetrics().staleFillPrevented, 1);
    assert.equal(store.kv.has(JOB_CACHE_KEYS.allJobs), false);

    // Next read fetches fresh data and caches newJobs safely under new epoch
    const secondResp = await getActiveJobsHttpResponse({ acceptsGzip: false });
    const secondJson = JSON.parse(secondResp.bodyBuffer.toString('utf8')) as {
      data: { id: string; title: string }[];
    };
    assert.equal(secondJson.data[0]!.id, 'new_1');
    assert.equal(store.kv.has(JOB_CACHE_KEYS.allJobs), true);

    // In-process invalidateJobCaches mid-refill also blocks stale overwrite
    store.kv.delete(JOB_CACHE_KEYS.allJobs);
    resetJobCacheMetrics();
    let releaseInProcessFetch!: () => void;
    const inProcessGate = new Promise<void>((resolve) => {
      releaseInProcessFetch = resolve;
    });
    setJobCacheDbFetcherForTest(async () => {
      await inProcessGate;
      return oldJobs;
    });
    const slowPromise2 = getActiveJobsHttpResponse({ acceptsGzip: false });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await invalidateJobCaches('new_1');
    releaseInProcessFetch();
    await slowPromise2;
    assert.equal(getJobCacheMetrics().staleFillPrevented, 1);
    assert.equal(store.kv.has(JOB_CACHE_KEYS.allJobs), false);
  });

  it('fails open to PostgreSQL with HTTP 200 when Redis errors, times out, or disconnects', async () => {
    store.kv.set(
      JOB_CACHE_KEYS.allJobs,
      gzipSync(Buffer.from('{"success":true,"source":"cache","data":[]}', 'utf8')),
    );

    store.failReadsWith = new Error('Command timed out');
    const errRes = await fetch(baseUrl, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(errRes.status, 200);
    const errJson = (await errRes.json()) as { source: string; data: unknown[] };
    assert.equal(errJson.source, 'database');
    assert.equal(errJson.data.length, 20);
    assert.equal(getJobCacheMetrics().dbFallbacks, 1);

    store.failReadsWith = null;
    store.status = 'close';
    const closedRes = await fetch(baseUrl, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(closedRes.status, 200);
    const closedJson = (await closedRes.json()) as { source: string; data: unknown[] };
    assert.equal(closedJson.source, 'database');
    assert.equal(closedJson.data.length, 20);
    assert.equal(getJobCacheMetrics().dbFallbacks, 2);
  });

  it('shares a cold refill between plain, gzip and match requests without mixing responses', async () => {
    const [gzip, plain, matches] = await Promise.all([
      getActiveJobsHttpResponse({ acceptsGzip: true }),
      getActiveJobsHttpResponse({ acceptsGzip: false }),
      getActiveJobsWithCache(),
    ]);
    assert.equal(dbFetchCount, 1);
    assert.equal(getJobCacheMetrics().singleflightCoalesced, 2);
    assert.equal(gzip.contentEncoding, 'gzip');
    assert.equal(plain.contentEncoding, null);
    assert.deepEqual(gunzipSync(gzip.bodyBuffer), plain.bodyBuffer);
    assert.equal(JSON.parse(plain.bodyBuffer.toString()).source, 'database');
    assert.deepEqual(matches.jobs, dbJobs);
  });

  it('bypasses the feed without replacing a cached response or changing hit counts', async () => {
    await getActiveJobsWithCache();
    const before = getJobCacheMetrics();
    dbJobs = [];
    const bypass = await getActiveJobsHttpResponse({ bypassCache: true, acceptsGzip: true });
    assert.deepEqual(JSON.parse(gunzipSync(bypass.bodyBuffer).toString()), {
      success: true, source: 'database', data: [],
    });
    assert.deepEqual(getJobCacheMetrics(), before);
    assert.equal((await getActiveJobsWithCache()).jobs.length, 20);
  });

  it('evicts the feed and just the affected job detail in one epoch change', async () => {
    const detail = JOB_CACHE_KEYS.singleJob('job_0');
    const other = JOB_CACHE_KEYS.singleJob('job_1');
    for (const key of [JOB_CACHE_KEYS.allJobs, detail, other]) store.kv.set(key, Buffer.from('old'));

    await invalidateJobCaches('job_0');
    assert.equal(store.kv.get(JOB_CACHE_KEYS.allJobsEpoch)?.toString(), '1');
    assert.equal(store.kv.has(JOB_CACHE_KEYS.allJobs), false);
    assert.equal(store.kv.has(detail), false);
    assert.equal(store.kv.has(other), true);
  });
});
