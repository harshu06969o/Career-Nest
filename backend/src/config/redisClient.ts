/**
 * @file redisClient.ts
 * @description Redis Client Instance & Configurable Read Pool for Cache-Aside & Short-Lived Tokens.
 *
 * Fault Tolerance & Graceful Degradation:
 * - Preserves `commandTimeout: 1_000` (overridable via `REDIS_COMMAND_TIMEOUT_MS`) so Redis
 *   stalls never hang HTTP requests silently: `safeRedis*` helpers fall back cleanly to PostgreSQL.
 * - Uses `keepAlive: 15_000` and `enableReadyCheck: false` to prevent idle cloud TLS socket drops
 *   and avoid redundant `INFO` handshake round-trips on connect/reconnect.
 * - Defaults `REDIS_READ_POOL_SIZE` to `1` (empirically faster and zero-fallback vs `poolSize=4`
 *   on Upstash TLS; still configurable `1..8` via `setRedisReadPoolSize` / env var).
 */

import { Redis } from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

function parsePositiveTimeoutMs(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const REDIS_BASE_OPTIONS = {
  maxRetriesPerRequest: 1,
  connectTimeout: parsePositiveTimeoutMs(process.env['REDIS_CONNECT_TIMEOUT_MS'], 10_000),
  commandTimeout: parsePositiveTimeoutMs(process.env['REDIS_COMMAND_TIMEOUT_MS'], 1_000),
  keepAlive: 15_000,
  enableReadyCheck: false,
  retryStrategy(times: number) {
    return Math.min(times * 100, 2_000);
  },
};

const redisClient = new Redis(redisUrl, REDIS_BASE_OPTIONS);

redisClient.on('connect', () => {
  console.log('✅ Redis client connected successfully');
});

redisClient.on('error', (err: Error) => {
  console.error('⚠️ Redis client error (falling back to database):', err.message);
});

// Optional persistent read connections (empirical Upstash benchmarks showed pool=1 outperforms
// multi-socket pools due to zero TLS connection churn; override via REDIS_READ_POOL_SIZE=1..8)
const readPoolExtras: Redis[] = [];
let configuredReadPoolSize = Math.max(
  1,
  Math.min(8, Number(process.env['REDIS_READ_POOL_SIZE'] ?? '1') || 1),
);
let readRoundRobinIdx = 0;

function ensureReadPoolExtras(): void {
  if (redisClient.status === 'end' || redisClient.status === 'close') {
    return;
  }
  const targetExtras = Math.max(0, configuredReadPoolSize - 1);
  while (readPoolExtras.length < targetExtras) {
    const client = new Redis(redisUrl, {
      ...REDIS_BASE_OPTIONS,
      lazyConnect: false,
    });
    client.on('error', (err: Error) => {
      console.error('⚠️ Redis read-pool client error:', err.message);
    });
    readPoolExtras.push(client);
  }
}

/**
 * Sets persistent Redis read-pool size (1..8) dynamically for A/B evaluation.
 */
export async function setRedisReadPoolSize(size: number): Promise<void> {
  const clamped = Math.max(1, Math.min(8, Math.floor(size)));
  configuredReadPoolSize = clamped;
  while (readPoolExtras.length > clamped - 1) {
    const extra = readPoolExtras.pop();
    if (extra) {
      await extra.quit().catch(() => extra.disconnect());
    }
  }
  ensureReadPoolExtras();
}

export function getRedisReadPoolSize(): number {
  return configuredReadPoolSize;
}

/**
 * Returns the next persistent Redis client for cache reads (single or pooled).
 */
export function getRedisReadClient(): Redis {
  if (configuredReadPoolSize <= 1 || redisClient.status === 'end' || redisClient.status === 'close') {
    return redisClient;
  }
  ensureReadPoolExtras();
  const candidates = [redisClient, ...readPoolExtras];
  const readyClients = candidates.filter((c) => c.status === 'ready');
  const activePool = readyClients.length > 0 ? readyClients : [redisClient];
  const chosen = activePool[readRoundRobinIdx % activePool.length]!;
  readRoundRobinIdx = (readRoundRobinIdx + 1) % activePool.length;
  return chosen;
}

/**
 * Waits for a single Redis client to finish TCP/TLS/AUTH handshake (`status === 'ready'`)
 * before commands constrained by `commandTimeout` are issued (prevents cold-connect timeouts).
 */
export async function waitForRedisClientReady(
  client: Redis = redisClient,
  timeoutMs = 10_000,
): Promise<boolean> {
  if (client.status === 'ready') {
    return true;
  }
  if (client.status === 'end' || client.status === 'close') {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.off('ready', onReady);
      client.off('end', onClosed);
      client.off('close', onClosed);
      resolve(ready);
    };

    const onReady = () => finish(true);
    const onClosed = () => finish(false);
    const timer = setTimeout(() => finish(client.status === 'ready'), Math.max(50, timeoutMs));
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    client.once('ready', onReady);
    client.once('end', onClosed);
    client.once('close', onClosed);
  });
}

/**
 * Waits for all configured read-pool sockets to reach `'ready'` (so cold TLS handshakes
 * settle before read commands execute under `commandTimeout: 1_000`).
 */
export async function waitForRedisReadPoolReady(timeoutMs = 10_000): Promise<number> {
  if (configuredReadPoolSize <= 1 || redisClient.status === 'end' || redisClient.status === 'close') {
    return redisClient.status === 'ready' ? 1 : 0;
  }
  ensureReadPoolExtras();
  const pool = [redisClient, ...readPoolExtras];
  const deadline = Date.now() + timeoutMs;

  await Promise.all(
    pool.map(
      (client) =>
        new Promise<void>((resolve) => {
          if (client.status === 'ready') {
            resolve();
            return;
          }
          const remaining = Math.max(100, deadline - Date.now());
          const timer = setTimeout(() => {
            client.off('ready', onReady);
            resolve();
          }, remaining);
          const onReady = () => {
            clearTimeout(timer);
            resolve();
          };
          client.once('ready', onReady);
        }),
    ),
  );

  return pool.filter((c) => c.status === 'ready').length;
}

/**
 * Cleanly shuts down extra pooled read connections when disconnecting or during outage tests.
 */
export function disconnectRedisReadPool(): void {
  while (readPoolExtras.length > 0) {
    const extra = readPoolExtras.pop();
    extra?.disconnect();
  }
}

redisClient.on('end', () => {
  disconnectRedisReadPool();
});

export default redisClient;
