/**
 * ============================================================================
 * HTTP & WEBSOCKET SERVER ENTRY POINT (server.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Serves as the primary entry point of the CareerNest backend application.
 * - Verifies connection to Redis before accepting user traffic.
 * - Creates a unified HTTP server wrapping the Express app so that:
 *   * Express REST API endpoints
 *   * Socket.io real-time WebSocket connections
 *   share the EXACT same network port without port conflicts.
 * - Starts the BullMQ background worker for asynchronous resume parsing.
 * - Begins listening for incoming connections on the configured PORT.
 * 
 * ARCHITECTURAL CONCEPT: SHARED HTTP/WEBSOCKET PORT
 * - A client connects via HTTP to `http://localhost:5000/api/...`
 * - When establishing a WebSocket connection, the browser sends an HTTP Upgrade
 *   request to `ws://localhost:5000/socket.io/...`
 * - Node's raw `http.createServer(app)` allows Socket.io to intercept the upgrade
 *   handshake while delegating regular REST traffic to Express.
 * 
 * CONNECTS TO:
 * - Express App (`./app.js`): Middleware and route pipeline
 * - Redis Client (`./config/redisClient.js`): Connection verification
 * - Socket Server (`./config/socketServer.js`): WebSocket initialization
 * - Resume Worker (`./workers/resumeParser.worker.js`): Background queue worker
 * ============================================================================
 */

import { createServer } from 'http';
import dotenv from 'dotenv';
import app from './app.js';
import redisClient from './config/redisClient.js';
import { initSocketServer } from './config/socketServer.js';
import { createResumeWorker } from './workers/resumeParser.worker.js';

// Load environment variables from .env file
dotenv.config();

// Port configuration (defaults to 5000 if not specified in environment)
const PORT = process.env['PORT'] ?? 5000;

/**
 * Boots the server and background infrastructure services.
 */
const startServer = async (): Promise<void> => {
  try {
    // 1. Verify Redis connectivity prior to accepting traffic
    const pingResult = await redisClient.ping();
    console.log(`[Redis] Health Check: Connection successful (${pingResult})`);

    // 2. Create raw Node HTTP server wrapping the Express application
    const httpServer = createServer(app);

    // 3. Attach Socket.io WebSocket server to share the HTTP port
    initSocketServer(httpServer);
    console.log('[Socket.io] Real-time gateway attached to HTTP server');

    // 4. Initialize the background BullMQ resume parsing worker
    createResumeWorker();
    console.log('[BullMQ] Background resume worker initialized');

    // 5. Start listening for incoming network connections
    httpServer.listen(PORT, () => {
      console.log(`[CareerNest] Server running in ${process.env['NODE_ENV'] ?? 'development'} mode on port ${PORT}`);
    });
  } catch (error) {
    console.error('[Server] Fatal error during startup:', error);
    process.exit(1); // Exit with error code so container orchestrator can restart
  }
};

// Bootstrap the server
startServer();
