/** Bind HTTP first. Redis and the resume worker may be unavailable during a Render deploy. */
import { once } from 'node:events';
import { createServer, type Server as HttpServer } from 'node:http';
import { Worker } from 'bullmq';
import type { Application } from 'express';
import { Redis } from 'ioredis';
import type { Server as SocketServer } from 'socket.io';
import app from './app.js';
import prisma from './config/prismaClient.js';
import redisClient, {
  disconnectRedisReadPool,
  waitForRedisClientReady,
  waitForRedisReadPoolReady,
} from './config/redisClient.js';
import { initSocketServer } from './config/socketServer.js';
import { createResumeWorker } from './workers/resumeParser.worker.js';

export function parseServerPort(rawPort: string | undefined, fallback = 5000): number {
  const value = rawPort?.trim();
  if (!value || !/^\d+$/.test(value)) return fallback;

  // Port 0 lets the OS pick a free port for tests.
  const port = Number(value);
  return port <= 65535 ? port : fallback;
}

export async function startApplication(deps: BootstrapDependencies = {}): Promise<StartedApplication> {
  const host = deps.host ?? (process.env['HOST']?.trim() || '0.0.0.0');
  const port = deps.port ?? parseServerPort(process.env['PORT']);
  const httpServer = createServer(deps.expressApp ?? app);
  let sockets: SocketServer | undefined;
  if (deps.attachSocketServer) {
    deps.attachSocketServer(httpServer);
  } else {
    sockets = initSocketServer(httpServer);
  }

  // once rejects on a bind error. Only a listening server may start background work.
  httpServer.listen(port, host);
  await once(httpServer, 'listening');
  httpServer.on('error', error => {
    console.error('[Server] HTTP listener error:', error);
    deps.onListenError?.(error);
  });

  const address = httpServer.address();
  const boundPort = address && typeof address === 'object' ? address.port : port;
  console.log(`[CareerNest] Listening on ${host}:${boundPort}`);

  let resumeWorker: StartedApplication['resumeWorker'] = null;
  let workerEverConnected = true;
  try {
    const startWorker = deps.startResumeWorker ?? createResumeWorker;
    resumeWorker = startWorker();

    // BullMQ leaves the worker's externally supplied Redis connection open on close.
    if (resumeWorker instanceof Worker && resumeWorker.opts.connection instanceof Redis) {
      const connection = resumeWorker.opts.connection;
      workerEverConnected = connection.status === 'ready';
      connection.once('ready', () => { workerEverConnected = true; });
      resumeWorker.once('closed', () => connection.disconnect());
    }
  } catch (error) {
    console.warn('[BullMQ] Worker unavailable. HTTP remains online.', error);
  }

  const redis = deps.redis ?? redisClient;
  const warmupPromise = warmUpRedisInfrastructure({
    redis,
    waitForRedisReady: deps.waitForRedisReady ?? (ms => waitForRedisClientReady(redisClient, ms)),
    waitForPoolReady: deps.waitForPoolReady ?? waitForRedisReadPoolReady,
    timeoutMs: deps.redisWarmupTimeoutMs,
  });

  async function shutdown() {
    // Drain requests and jobs before closing their stores. Never wait for a stalled warmup.
    const closeHttp = sockets
      ? sockets.close()
      : new Promise<void>(resolve => httpServer.close(() => resolve()));
    // A worker that never connected has no jobs to drain and could wait forever for Redis.
    await Promise.allSettled([closeHttp, resumeWorker?.close(!workerEverConnected)]);

    const disconnectPool = deps.disconnectReadPool ?? disconnectRedisReadPool;
    const disconnectPrisma = deps.disconnectPrisma ?? (() => prisma.$disconnect());
    disconnectPool();
    await Promise.allSettled([closeRedis(redis), disconnectPrisma()]);
  }

  return { httpServer, host, port: boundPort, resumeWorker, warmupPromise, shutdown };
}

async function closeRedis(redis: RedisStartupClient) {
  if (!redis.quit) return redis.disconnect?.();
  await redis.quit().catch(() => redis.disconnect?.());
}

export async function warmUpRedisInfrastructure(options: {
  redis: RedisStartupClient;
  waitForRedisReady: (timeoutMs?: number) => Promise<boolean>;
  waitForPoolReady: (timeoutMs?: number) => Promise<number>;
  timeoutMs?: number | undefined;
}): Promise<WarmupResult> {
  const timeout = options.timeoutMs ?? 10_000;
  try {
    const ready = await options.waitForRedisReady(timeout);
    if (!ready) {
      console.warn('[Redis] Not ready. Job reads can fall back to PostgreSQL.');
      return { ok: false, reason: 'not_ready_timeout' };
    }

    const ping = await options.redis.ping();
    const readyPoolCount = await options.waitForPoolReady(timeout);
    console.log(`[Redis] ${ping}. Ready connections: ${readyPoolCount}`);
    return { ok: true, ping, readyPoolCount };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn('[Redis] Warmup failed. Job reads can fall back to PostgreSQL.', reason);
    return { ok: false, reason };
  }
}

// Tests substitute local dependencies to exercise startup without cloud services.
export interface WarmupResult {
  ok: boolean;
  ping?: string;
  readyPoolCount?: number;
  reason?: string;
}

export interface RedisStartupClient {
  ping: () => Promise<string>;
  quit?: () => Promise<unknown>;
  disconnect?: () => void;
}

export interface BootstrapDependencies {
  expressApp?: Application | undefined;
  port?: number | undefined;
  host?: string | undefined;
  attachSocketServer?: ((httpServer: HttpServer) => unknown) | undefined;
  startResumeWorker?: (() => Pick<Worker, 'close'>) | undefined;
  redis?: RedisStartupClient | undefined;
  waitForRedisReady?: ((timeoutMs?: number) => Promise<boolean>) | undefined;
  waitForPoolReady?: ((timeoutMs?: number) => Promise<number>) | undefined;
  disconnectReadPool?: (() => void) | undefined;
  disconnectPrisma?: (() => Promise<void>) | undefined;
  redisWarmupTimeoutMs?: number | undefined;
  onListenError?: ((err: Error) => void) | undefined;
}

export interface StartedApplication {
  httpServer: HttpServer;
  port: number;
  host: string;
  resumeWorker: Pick<Worker, 'close'> | null;
  warmupPromise: Promise<WarmupResult>;
  shutdown: () => Promise<void>;
}
