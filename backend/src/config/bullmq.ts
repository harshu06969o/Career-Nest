/**
 * @file bullmq.ts
 * @description BullMQ Queue Configuration (Asynchronous Background Job Broker).
 *
 * What is BullMQ?
 * BullMQ is a high-performance background job queue library built on Redis.
 *
 * Why do we use it in CareerNest?
 * When a student uploads a resume, extracting text from PDF and sending it to Google Gemini AI
 * takes 3 to 5 seconds. If we did that inside the HTTP request, the student's browser would freeze
 * waiting for a response.
 *
 * Instead, the upload endpoint:
 *   1. Uploads the file to Cloudinary in memory.
 *   2. Adds a job `{ resumeUrl, userId }` to `resumeQueue`.
 *   3. Returns HTTP 202 (Accepted) to the user immediately in <150ms!
 *   4. A BullMQ background worker (`resumeParser.worker.ts`) processes the job asynchronously.
 */

import { Queue, QueueEvents, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

export const RESUME_QUEUE_NAME = 'resume-parse';

// Retain completed & failed jobs for 24h (> 15m upload token TTL) without count-based
// premature eviction so BullMQ custom jobId deduplication remains active across token lifetime.
export const RESUME_JOB_DEFAULT_OPTIONS: JobsOptions = {
  attempts: 3, // 1 initial attempt + 2 exponential retries
  backoff: {
    type: 'exponential',
    delay: 3000,
  },
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 86_400 },
};

// BullMQ requires dedicated Redis connection instances with maxRetriesPerRequest set to null.
// `lazyConnect: true` avoids opening background sockets solely from importing controllers in tests.
export const bullRedis = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 10_000,
  keepAlive: 15_000,
  enableReadyCheck: false,
  lazyConnect: true,
});
export const bullEventsRedis = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 10_000,
  keepAlive: 15_000,
  enableReadyCheck: false,
  lazyConnect: true,
});

bullRedis.on('error', (err) => {
  console.error('[BullMQ:redis] Connection error:', err.message);
});
bullEventsRedis.on('error', (err) => {
  console.error('[BullMQ:events-redis] Connection error:', err.message);
});

export function createResumeQueue(queueName = RESUME_QUEUE_NAME): Queue {
  const queue = new Queue(queueName, {
    connection: bullRedis,
    defaultJobOptions: RESUME_JOB_DEFAULT_OPTIONS,
  });
  queue.on('error', (err) => {
    console.error(`[BullMQ:${queueName}] Queue error:`, err.message);
  });
  return queue;
}

// ── Resume Parsing Queue ──────────────────────────────────────────────────────
export const resumeQueue = createResumeQueue(RESUME_QUEUE_NAME);

// ── Lazy Queue Events Listener ────────────────────────────────────────────────
let realQueueEvents: QueueEvents | null = null;

export function getResumeQueueEvents(): QueueEvents {
  if (!realQueueEvents) {
    realQueueEvents = new QueueEvents(RESUME_QUEUE_NAME, {
      connection: bullEventsRedis,
    });
  }
  return realQueueEvents;
}

export const resumeQueueEvents: QueueEvents = new Proxy({} as QueueEvents, {
  get(_target, prop) {
    if (prop === 'close' && !realQueueEvents) {
      return async () => undefined;
    }
    const instance = getResumeQueueEvents();
    const value = Reflect.get(instance, prop, instance) as unknown;
    return typeof value === 'function' ? (value as Function).bind(instance) : value;
  },
});
