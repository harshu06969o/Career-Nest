/**
 * ============================================================================
 * GLOBAL AUTHENTICATION STORE (authStore.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Manages user authentication state across the entire React application.
 * - Stores the user's JWT token, user ID, email, and Role (`STUDENT`, `RECRUITER`, `ADMIN`).
 * - Automatically persists credentials to browser `localStorage` under key `careernest-auth`
 *   so users stay logged in when refreshing the page or reopening the browser.
 * - Provides action functions:
 *   * `setAuth(token, user)`: Saves session credentials on successful login/registration.
 *   * `logout()`: Clears credentials, destroys stored session, and redirects to home.
 * 
 * WHY ZUSTAND INSTEAD OF REDUX?
 * 1. Simplicity: No complex reducers, action types, dispatchers, or boilerplate code.
 * 2. Performance: Components can subscribe to individual state properties (e.g., only `isAuth`)
 *    and will only re-render when that specific slice of state changes.
 * 3. Tiny Footprint: Zustand is less than 1KB gzipped, compared to Redux Toolkit (~15KB+).
 * 
 * CONNECTS TO:
 * - React Router (`../App.tsx`): Route guarding via `ProtectedRoute`
 * - Axios Client (`../lib/axios.ts`): JWT bearer token header injection
 * - WebSocket Client (`../lib/socket.ts`): Handshake token authentication
 * ============================================================================
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

/**
 * Supported user roles in the platform.
 */
export type Role = 'STUDENT' | 'RECRUITER' | 'ADMIN';

/**
 * Decoded user metadata stored in authentication state.
 */
export interface AuthUser {
  userId: string;
  role: Role;
  email?: string;
}

/**
 * Shape of the Zustand authentication store.
 */
interface AuthState {
  token: string | null;
  user: AuthUser | null;
  isAuth: boolean;
  setAuth: (token: string, user: AuthUser) => void;
  logout: () => void;
}

// ============================================================================
// STORE CREATION WITH PERSIST MIDDLEWARE
// ============================================================================

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      isAuth: false,

      /**
       * Saves authenticated user session and marks user as authenticated.
       */
      setAuth: (token, user) => set({ 
        token, 
        user, 
        isAuth: true 
      }),

      /**
       * Completely terminates user session:
       * 1. Purges persisted state from browser localStorage.
       * 2. Resets in-memory Zustand state to null/false.
       * 3. Redirects browser to landing page (`/`).
       */
      logout: () => {
        // Synchronously remove localStorage item to prevent any token resurrection
        localStorage.removeItem('careernest-auth');
        
        // Reset in-memory reactive state
        set({ token: null, user: null, isAuth: false });

        // Hard redirect to landing page (cleans up any active memory listeners)
        window.location.href = '/';
      },
    }),
    {
      name: 'careernest-auth', // Key used to store state in browser localStorage
    }
  )
);
