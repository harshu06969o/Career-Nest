/**
 * ============================================================================
 * SINGLETON WEBSOCKET CLIENT (socket.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Manages the client-side Socket.io WebSocket connection lifecycle.
 * - Implements the Singleton pattern: guarantees only ONE persistent connection
 *   exists per browser tab, preventing memory leaks and duplicate message listeners.
 * - Authenticates the WebSocket handshake using the current user's JWT.
 * - Automatically attempts reconnection with exponential backoff if the network drops.
 * - Exposes `getSocket()` to access the connection and `disconnectSocket()` for clean logout.
 * 
 * ARCHITECTURAL CONCEPTS:
 * 1. Singleton Instance:
 *    - All components (`NotificationBell`, `LiveChatDrawer`, `StudentDashboard`)
 *      call `getSocket()` to attach listeners to the SAME underlying TCP socket.
 * 2. Dynamic Auth Callback:
 *    - By providing `auth: (cb) => { cb({ token: getValidToken() }); }`, Socket.io
 *      dynamically queries the freshest token upon every auto-reconnection attempt.
 * 3. Graceful Transport Negotiation:
 *    - `transports: ['websocket', 'polling']` prioritizes ultra-fast WebSockets,
 *      falling back to HTTP long-polling if restricted corporate networks block WebSocket upgrades.
 * 
 * CONNECTS TO:
 * - Backend Socket Gateway (`backend/src/config/socketServer.ts`)
 * - Auth Store (`../store/authStore.ts`): Reads current JWT token
 * ============================================================================
 */

import { io, type Socket } from 'socket.io-client';
import { useAuthStore } from '../store/authStore';

/**
 * Safely resolves the active JWT token from memory or localStorage.
 */
function getValidToken(): string {
  const storeToken = useAuthStore.getState().token;
  if (storeToken) return storeToken;

  try {
    const rawState = localStorage.getItem('careernest-auth');
    if (!rawState) return '';
    const parsed = JSON.parse(rawState) as { state?: { token?: string | null } };
    return parsed?.state?.token ?? '';
  } catch {
    return '';
  }
}

/**
 * Derives the base backend URL without the '/api' prefix.
 */
const BACKEND_URL = import.meta.env.VITE_API_URL
  ? (import.meta.env.VITE_API_URL as string).replace('/api', '')
  : 'http://localhost:5000';

// In-memory singleton socket reference
let socket: Socket | null = null;

/**
 * Returns the shared Socket.io client instance, initializing it if not already connected.
 */
export function getSocket(): Socket {
  const token = getValidToken();

  if (!socket) {
    socket = io(BACKEND_URL, {
      auth: (callback) => {
        // Dynamically provide latest token on every connection/reconnection handshake
        callback({ token: getValidToken() });
      },
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
    });

    socket.on('connect', () => {
      console.log(`[Socket.io] Connected to server (ID: ${socket?.id})`);
    });

    socket.on('connect_error', (error) => {
      console.warn('[Socket.io] Connection error:', error.message);
      // Refresh token on auth failure
      if (socket) {
        socket.auth = { token: getValidToken() };
      }
    });

    socket.on('disconnect', (reason) => {
      console.log('[Socket.io] Disconnected:', reason);
    });
  } else {
    // Update existing socket's credentials
    socket.auth = { token };
    if (!socket.connected && token) {
      socket.connect();
    }
  }

  return socket;
}

/**
 * Cleanly disconnects the socket and clears the singleton reference upon user logout.
 */
export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
    console.log('[Socket.io] Connection cleanly terminated on logout');
  }
}
