/** Remember the signed-in user and token across page refreshes using browser storage. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Role = 'STUDENT' | 'RECRUITER' | 'ADMIN';

export interface AuthUser {
  userId: string;
  role: Role;
  email?: string;
}

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  isAuth: boolean;
  setAuth: (token: string, user: AuthUser) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      isAuth: false,

      setAuth: (token, user) => set({ 
        token, 
        user, 
        isAuth: true 
      }),

      logout: () => {
        // Clear both copies so refreshing the page cannot restore this session.
        localStorage.removeItem('careernest-auth');
        
        set({ token: null, user: null, isAuth: false });

        window.location.href = '/';
      },
    }),
    {
      name: 'careernest-auth', // Key used to store state in browser localStorage
    }
  )
);
