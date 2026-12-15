/** Send API requests through one client so pages share the same sign-in token and error handling. */
import axios from 'axios';
import toast from 'react-hot-toast';
import { useAuthStore } from '../store/authStore';

const api = axios.create({
  // Vite forwards /api to Express locally. Deployed builds can use an absolute URL.
  baseURL: (import.meta.env['VITE_API_URL'] as string | undefined) || '/api',
  headers: { 
    'Content-Type': 'application/json' 
  },
  timeout: 60_000, // Allow time for the server to extract job requirements.
});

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
