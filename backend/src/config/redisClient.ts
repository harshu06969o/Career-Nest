/** Cache reads share one Redis connection by default. Benchmarks can opt into a larger pool. */
import 'dotenv/config';
import { Redis } from 'ioredis';

function timeout(raw: string | undefined, fallback: number) {
  const ms = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(ms) && ms > 0 ? ms : fallback;
}

const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const options = {
  maxRetriesPerRequest: 1,
  connectTimeout: timeout(process.env['REDIS_CONNECT_TIMEOUT_MS'], 10_000),
  // Bound the wait before a job feed request falls back to PostgreSQL.
  commandTimeout: timeout(process.env['REDIS_COMMAND_TIMEOUT_MS'], 1_000),
  keepAlive: 15_000,
  enableReadyCheck: false,
  retryStrategy: (attempt: number) => Math.min(attempt * 100, 2_000),
};

function createClient() {
  const client = new Redis(redisUrl, options);
  client.on('error', error => console.error('[Redis] Connection error:', error.message));
  return client;
}

const redisClient = createClient();
export default redisClient;

// Wait for the TLS handshake before issuing a command with a short timeout.
export async function waitForRedisClientReady(client = redisClient, timeoutMs = 10_000): Promise<boolean> {
  if (client.status === 'ready') return true;
  if (client.status === 'end' || client.status === 'close') return false;

  return new Promise(resolve => {
    function finish(ready: boolean) {
      clearTimeout(timer);
      client.off('ready', onReady);
      client.off('end', onClosed);
      client.off('close', onClosed);
      resolve(ready);
    }

    const onReady = () => finish(true);
    const onClosed = () => finish(false);
    const timer = setTimeout(() => finish(client.status === 'ready'), Math.max(50, timeoutMs)).unref();
    client.once('ready', onReady);
    client.once('end', onClosed);
    client.once('close', onClosed);
  });
}

function poolSize(size: number) {
  return Math.max(1, Math.min(8, Math.floor(size) || 1));
}

let readPoolSize = poolSize(Number(process.env['REDIS_READ_POOL_SIZE']));
const readPool = [redisClient];
let nextRead = 0;

function ensureReadPool() {
  if (redisClient.status === 'end' || redisClient.status === 'close') return;
  while (readPool.length < readPoolSize) readPool.push(createClient());
}

export function getRedisReadPoolSize(): number {
  return readPoolSize;
}

export async function setRedisReadPoolSize(size: number): Promise<void> {
  readPoolSize = poolSize(size);
  for (const client of readPool.splice(readPoolSize)) {
    await client.quit().catch(() => client.disconnect());
  }
  ensureReadPool();
}

export function getRedisReadClient(): Redis {
  if (readPoolSize === 1 || redisClient.status === 'end' || redisClient.status === 'close') {
    return redisClient;
  }
  ensureReadPool();
  const ready = readPool.filter(client => client.status === 'ready');
  if (!ready.length) return redisClient;

  const client = ready[nextRead % ready.length];
  nextRead = (nextRead + 1) % ready.length;
  return client ?? redisClient;
}

export async function waitForRedisReadPoolReady(timeoutMs = 10_000): Promise<number> {
  if (readPoolSize === 1) return redisClient.status === 'ready' ? 1 : 0;
  ensureReadPool();
  await Promise.all(readPool.map(client => waitForRedisClientReady(client, timeoutMs)));
  return readPool.filter(client => client.status === 'ready').length;
}

export function disconnectRedisReadPool(): void {
  // The primary client also handles writes and has its own shutdown path.
  for (const client of readPool.splice(1)) client.disconnect();
}

redisClient.on('end', disconnectRedisReadPool);
