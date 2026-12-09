/**
 * ============================================================================
 * CENTRALIZED AXIOS HTTP CLIENT (axios.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Creates a single pre-configured Axios client instance for all API communications.
 * - Injects the JSON Web Token (JWT) into every outgoing HTTP request header.
 * - Handles race conditions during page reloads via synchronous localStorage fallbacks.
 * - Intercepts HTTP responses to globally handle expired sessions (401 Unauthorized)
 *   and server crashes (500 Internal Server Error) with friendly toast messages.
 * 
 * TOP INTERVIEW CONCEPTS IN THIS FILE:
 * 1. Request Interceptors:
 *    - Middleware for outbound network requests.
 *    - Automatically attaches `Authorization: Bearer <token>` so developers don't
 *      have to manually add headers to every single `api.get()` or `api.post()`.
 * 2. Hydration Race Condition Prevention:
 *    - Zustand's `persist` middleware hydrates state asynchronously.
 *    - On a hard page refresh (F5), `useAuthStore.getState().token` might briefly be null
 *      while asynchronous reading completes.
 *    - `getStoredToken()` directly and synchronously reads `careernest-auth` from `localStorage`,
 *      guaranteeing the very first request after a page refresh includes the JWT.
 * 3. Response Interceptor & Infinite Loop Guard:
 *    - Catches 401 Unauthorized responses to log the user out and clean up session state.
 *    - CRITICAL GUARD: Excludes `/auth/*` endpoints (e.g., login failure should show an error,
 *      not trigger an infinite logout redirect loop!).
 * 
 * CONNECTS TO:
 * - Auth Store (`../store/authStore.ts`): Reads token & invokes `logout()`
 * - React Hot Toast (`react-hot-toast`): Displays non-blocking UI alert banners
 * ============================================================================
 */

import axios from 'axios';
import toast from 'react-hot-toast';
import { useAuthStore } from '../store/authStore';

// ============================================================================
// 1. AXIOS INSTANCE INITIALIZATION
// ============================================================================

const api = axios.create({
  // In development: defaults to '/api', which the Vite proxy forwards to localhost:5000
  // In production: uses VITE_API_URL environment variable if provided
  baseURL: (import.meta.env['VITE_API_URL'] as string | undefined) || '/api',
  headers: { 
    'Content-Type': 'application/json' 
  },
  timeout: 60_000, // 60 seconds timeout (generous for heavy AI resume processing)
});

// ============================================================================
// 2. SYNCHRONOUS TOKEN HELPER (RACE CONDITION PREVENTION)
// ============================================================================

/**
 * Synchronously reads the JWT token directly from browser localStorage.
 * Ensures the token is immediately available even if Zustand store hydration is pending.
 */
function getStoredToken(): string | null {
  try {
    const rawState = localStorage.getItem('careernest-auth');
    if (!rawState) return null;

    // Zustand persist stores state under the schema: { state: { token, user, isAuth }, version: 0 }
    const parsed = JSON.parse(rawState) as { state?: { token?: string | null } };
    return parsed?.state?.token ?? null;
  } catch (error) {
    console.error('[Axios] Error reading stored token from localStorage:', error);
    return null;
  }
}

// ============================================================================
// 3. REQUEST INTERCEPTOR (ATTACH BEARER TOKEN)
// ============================================================================

api.interceptors.request.use(
  (config) => {
    // Prefer the active in-memory Zustand token; fallback to synchronous localStorage read
    const token = useAuthStore.getState().token ?? getStoredToken();
    
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  },
  (error) => Promise.reject(error)
);

// ============================================================================
// 4. RESPONSE INTERCEPTOR (GLOBAL ERROR HANDLING)
// ============================================================================

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      const requestUrl = error.config?.url ?? '';

      // Check if this error was from a login or registration attempt
      const isAuthEndpoint = requestUrl.includes('/auth/');

      // If token expired or is invalid (401), log user out unless they're already on /auth
      if (status === 401 && !isAuthEndpoint) {
        useAuthStore.getState().logout();
        toast.error('Session expired. Please sign in again.');
      } else if (status !== undefined && status >= 500) {
        // Global 500 handler: display server message or fallback notification
        const serverMessage =
          (error.response?.data as { message?: string })?.message ??
          'Something went wrong on our end. Please try again.';
        toast.error(serverMessage);
      }
    }

    return Promise.reject(error);
  }
);

export default api;
