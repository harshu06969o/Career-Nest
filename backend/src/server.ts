/** Start the API and handle shutdown signals from the host. */
import 'dotenv/config';
import { startApplication } from './bootstrap.js';
import { closeResumeQueue } from './config/bullmq.js';

try {
  const app = await startApplication({ onListenError: () => process.exit(1) });
  let shuttingDown = false;

  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}. Shutting down...`);

    // A stalled connection must not keep a Render redeploy waiting indefinitely.
    setTimeout(() => process.exit(0), 5_000).unref();
    await app.shutdown();
    await closeResumeQueue();
  }

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
} catch (error) {
  console.error('[Server] Fatal error during startup:', error);
  process.exit(1);
}
