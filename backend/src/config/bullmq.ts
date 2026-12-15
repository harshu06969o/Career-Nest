/** Queue slow PDF parsing so the upload endpoint can return HTTP 202. */
import 'dotenv/config';
import { Queue, QueueEvents, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const RESUME_QUEUE_NAME = 'resume-parse';

// Keep job IDs longer than the upload token lasts so retries cannot enqueue duplicates.
export const RESUME_JOB_DEFAULT_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 3_000 },
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 86_400 },
};

function createConnection(name: string) {
  const connection = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
    connectTimeout: 10_000,
    keepAlive: 15_000,
    enableReadyCheck: false,
    lazyConnect: true,
  });
  connection.on('error', error => console.error(`[BullMQ:${name}]`, error.message));
  return connection;
}

// Event listeners need their own connection because they block while waiting for jobs.
export const bullRedis = createConnection('redis');
export const bullEventsRedis = createConnection('events-redis');

export function createResumeQueue(queueName = RESUME_QUEUE_NAME): Queue {
  const queue = new Queue(queueName, {
    connection: bullRedis,
    defaultJobOptions: RESUME_JOB_DEFAULT_OPTIONS,
  });
  queue.on('error', error => console.error(`[BullMQ:${queueName}]`, error.message));
  return queue;
}

export const resumeQueue = createResumeQueue();

// Keep the benchmark API lazy. Closing an unused listener should never open a socket.
let events: QueueEvents | undefined;
export const resumeQueueEvents = new Proxy({} as QueueEvents, {
  get(_target, key) {
    if (key === 'close' && !events) return async () => {};
    events ??= new QueueEvents(RESUME_QUEUE_NAME, { connection: bullEventsRedis });
    const value: unknown = Reflect.get(events, key);
    return typeof value === 'function' ? value.bind(events) : value;
  },
});

export async function closeResumeQueue(): Promise<void> {
  await Promise.allSettled([resumeQueue.close(), events?.close()]);
  bullRedis.disconnect();
  bullEventsRedis.disconnect();
}
