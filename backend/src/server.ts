/**
 * ============================================================================
 * HTTP & WEBSOCKET SERVER ENTRY POINT (server.ts)
 * ============================================================================
 *
 * Boots the Express + Socket.IO HTTP server immediately via `bootstrap.ts`,
 * starts the BullMQ background worker, warms Redis asynchronously without
 * blocking cloud port checks, and wires graceful shutdown handlers.
 * ============================================================================
 */

import dotenv from 'dotenv';
import { startApplication } from './bootstrap.js';

// Load environment variables from .env file in local development
dotenv.config();

const startServer = async (): Promise<void> => {
  try {
    const running = await startApplication({
      onListenError: () => {
        process.exit(1);
      },
    });

    let shuttingDown = false;
    const handleShutdownSignal = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[Server] Received ${signal}. Closing server gracefully...`);
      // 5s safety ceiling so stuck sockets cannot hang process exit during Render redeploys
      const forceExitTimer = setTimeout(() => {
        process.exit(0);
      }, 5_000);
      // .unref() lets Node exit right away if graceful shutdown finishes before 5 seconds
      if (typeof forceExitTimer.unref === 'function') {
        forceExitTimer.unref();
      }
      void running.shutdown().finally(() => {
        clearTimeout(forceExitTimer);
        process.exit(0);
      });
    };

    process.once('SIGTERM', () => handleShutdownSignal('SIGTERM'));
    process.once('SIGINT', () => handleShutdownSignal('SIGINT'));
  } catch (error) {
    console.error('[Server] Fatal error during startup:', error);
    process.exit(1);
  }
};

// Bootstrap the server unconditionally when launched via `node dist/server.js`
void startServer();
