/**
 * ============================================================================
 * VITE CONFIGURATION (vite.config.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Configures the Vite development server and build tool for React.
 * - Sets up a development proxy to prevent CORS issues during local coding:
 *   * Any request to `/api/*` is forwarded to `http://localhost:5000` (Node/Express backend).
 *   * Any request to `/socket.io/*` is upgraded and forwarded to `http://localhost:5000` (WebSockets).
 * 
 * WHY USE A DEV PROXY?
 * - In production, the frontend and backend are often served from the same domain or behind a reverse proxy.
 * - In local development, the frontend runs on port 5173 and backend on port 5000.
 * - The proxy allows frontend code to write relative URLs like `/api/jobs` without hardcoding ports!
 * ============================================================================
 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],

  server: {
    port: 5173, // Frontend dev server runs on http://localhost:5173
    proxy: {
      // Forward REST API requests to Express backend
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        secure: false,
      },
      // Forward WebSocket connections to Socket.io backend
      '/socket.io': {
        target: 'http://localhost:5000',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
