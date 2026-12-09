/**
 * @file redisClient.ts
 * @description Redis Client Instance & Configurable Read Pool for Cache-Aside & Short-Lived Tokens.
 *
 * Fault Tolerance & Graceful Degradation:
 * - Preserves `commandTimeout: 1_000` so Redis stalls never hang HTTP requests silently:
 *   `safeRedis*` helpers catch errors and fall back cleanly to PostgreSQL.
 * - Optional persistent read-client pool eliminates single-socket TLS head-of-line queuing under
 *   concurrent cache hits when enabled (`REDIS_READ_POOL_SIZE` / `setRedisReadPoolSize`).
 */

import { Redis } from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

const REDIS_BASE_OPTIONS = {
  maxRetriesPerRequest: 1,
  connectTimeout: 5_000,
  commandTimeout: 1_000,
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

// Optional persistent read connections for benchmarking/high concurrency
const readPoolExtras: Redis[] = [];
let configuredReadPoolSize = Math.max(
  1,
  Math.min(8, Number(process.env['REDIS_READ_POOL_SIZE'] ?? '4') || 4),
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
