/**
 * @file bootstrap.ts
 * @description Non-Blocking HTTP/WebSocket Application Bootstrap & Graceful Shutdown.
 *
 * Architectural Guarantee for Cloud PaaS (Render / Railway / Fly):
 * - Binds the Express + Socket.IO HTTP server on `0.0.0.0:$PORT` FIRST so platform port
 *   scanners succeed immediately without waiting on remote TLS handshakes.
 * - Initializes BullMQ worker and runs Redis health/read-pool warmup AFTER port binding
 *   and strictly non-fatally: transient Redis cold-connect delays or `Command timed out`
 *   errors never abort server boot (`process.exit(1)`), because CareerNest's cache and
 *   API layers fail open cleanly to PostgreSQL while `ioredis` reconnects.
 */

import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Worker } from 'bullmq';
import type { Application } from 'express';
import app from './app.js';
import prisma from './config/prismaClient.js';
import redisClient, {
  disconnectRedisReadPool,
  waitForRedisClientReady,
  waitForRedisReadPoolReady,
} from './config/redisClient.js';
import { initSocketServer } from './config/socketServer.js';
import { createResumeWorker } from './workers/resumeParser.worker.js';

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

/**
 * Parses `process.env.PORT` safely into a valid TCP port (0..65535, where 0 asks the OS for an ephemeral test port).
 */
export function parseServerPort(rawPort: string | undefined, fallback = 5000): number {
  if (rawPort === undefined) return fallback;
  const trimmed = rawPort.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : fallback;
}

/**
 * Waits for primary Redis TLS/AUTH handshake completion before issuing `PING`,
 * then warms any extra read-pool connections. Always fails gracefully instead of throwing.
 */
export async function warmUpRedisInfrastructure(options: {
  redis: RedisStartupClient;
  waitForRedisReady: (timeoutMs?: number) => Promise<boolean>;
  waitForPoolReady: (timeoutMs?: number) => Promise<number>;
  timeoutMs?: number | undefined;
}): Promise<WarmupResult> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    const ready = await options.waitForRedisReady(timeoutMs);
    if (!ready) {
      console.warn(
        `[Redis] Startup warmup skipped: primary client not ready within ${timeoutMs}ms — continuing with PostgreSQL fallback.`,
      );
      return { ok: false, reason: 'not_ready_timeout' };
    }

    const ping = await options.redis.ping();
    const readyPoolCount = await options.waitForPoolReady(timeoutMs);
    console.log(
      `[Redis] Health Check: Connection successful (${ping}), read pool ready: ${readyPoolCount}`,
    );
    return { ok: true, ping, readyPoolCount };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(
      `[Redis] Startup warmup degraded (${reason}) — HTTP server remains online with PostgreSQL fallback.`,
    );
    return { ok: false, reason };
  }
}

/**
 * Starts the HTTP + Socket.IO server immediately, then initializes BullMQ worker and
 * non-blocking Redis warmup.
 */
export async function startApplication(
  deps: BootstrapDependencies = {},
): Promise<StartedApplication> {
  const expressApp = deps.expressApp ?? app;
  const port = deps.port ?? parseServerPort(process.env['PORT'], 5000);
  const host = deps.host ?? (process.env['HOST']?.trim() || '0.0.0.0');
  const attachSocketServer = deps.attachSocketServer ?? initSocketServer;
  const startResumeWorker = deps.startResumeWorker ?? (() => createResumeWorker());
  const redis = deps.redis ?? redisClient;
  const waitForRedisReady =
    deps.waitForRedisReady ?? ((ms = 10_000) => waitForRedisClientReady(redisClient, ms));
  const waitForPoolReady =
    deps.waitForPoolReady ?? ((ms = 10_000) => waitForRedisReadPoolReady(ms));
  const disconnectReadPool = deps.disconnectReadPool ?? disconnectRedisReadPool;
  const disconnectPrisma = deps.disconnectPrisma ?? (() => prisma.$disconnect());

  // 1. Wrap Express in raw HTTP server and attach Socket.IO before binding port
  const httpServer = createServer(expressApp);
  attachSocketServer(httpServer);
  console.log('[Socket.io] Real-time gateway attached to HTTP server');

  // 2. Bind HTTP port immediately so cloud port scanners succeed without waiting on external TLS I/O
  await new Promise<void>((resolve, reject) => {
    // Catch startup listen errors (such as EADDRINUSE) only until bound, then swap to runtime error handling
    const onBootError = (err: Error) => {
      reject(err);
    };
    httpServer.once('error', onBootError);
    httpServer.listen(port, host, () => {
      httpServer.off('error', onBootError);
      resolve();
    });
  });

  httpServer.on('error', (err) => {
    console.error('[Server] Fatal HTTP listener error:', err);
    deps.onListenError?.(err);
  });

  const addr = httpServer.address();
  const boundPort = addr && typeof addr === 'object' ? (addr as AddressInfo).port : port;
  console.log(
    `[CareerNest] Server running in ${process.env['NODE_ENV'] ?? 'development'} mode on ${host}:${boundPort}`,
  );

  // 3. Initialize background BullMQ worker without risking HTTP server availability
  let resumeWorker: Pick<Worker, 'close'> | null = null;
  try {
    resumeWorker = startResumeWorker();
    console.log('[BullMQ] Background resume worker initialized');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[BullMQ] Resume worker initialization warning (HTTP API remains active): ${msg}`);
  }

  // 4. Warm up primary Redis + read pool asynchronously in the background (non-fatal)
  const warmupPromise = warmUpRedisInfrastructure({
    redis,
    waitForRedisReady,
    waitForPoolReady,
    timeoutMs: deps.redisWarmupTimeoutMs,
  });

  const shutdown = async (): Promise<void> => {
    await warmupPromise.catch(() => undefined);
    await resumeWorker?.close().catch(() => undefined);
    disconnectReadPool();
    if (typeof redis.quit === 'function') {
      await redis.quit().catch(() => {
        redis.disconnect?.();
      });
    } else {
      redis.disconnect?.();
    }
    await disconnectPrisma().catch(() => undefined);
    await new Promise<void>((resolve) => {
      if (!httpServer.listening) {
        resolve();
        return;
      }
      httpServer.close(() => resolve());
    });
  };

  return {
    httpServer,
    port: boundPort,
    host,
    resumeWorker,
    warmupPromise,
    shutdown,
  };
}
