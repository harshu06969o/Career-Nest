/**
 * ============================================================================
 * GOOGLE OAUTH CALLBACK HANDLER (OAuthCallback.tsx)
 * ============================================================================
 *
 * Exchanges the short-lived one-time `?code=` redirect parameter via
 * `POST /api/auth/oauth/exchange` so JWTs never appear in browser URL history.
 */

import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/axios';
import { useAuthStore, type Role } from '../store/authStore';

interface ExchangeResponse {
  success: boolean;
  data: {
    token: string;
    user: {
      userId: string;
      email: string;
      role: Role;
    };
  };
}

export default function OAuthCallback() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const setAuth = useAuthStore((s) => s.setAuth);

  // Guard against React StrictMode double execution so the single-use code is exchanged once
  const processed = useRef(false);

  useEffect(() => {
    if (processed.current) return;
    processed.current = true;

    const code = searchParams.get('code');
    if (!code) {
      toast.error('Google login failed. Please try again.');
      navigate('/auth', { replace: true });
      return;
    }

    const completeLogin = async () => {
      try {
        const { data: res } = await api.post<ExchangeResponse>('/auth/oauth/exchange', { code });
        const { token, user } = res.data;

        setAuth(token, { userId: user.userId, email: user.email, role: user.role });
        toast.success('Welcome back! 🎉');

        const destination =
          user.role === 'STUDENT' ? '/student' : user.role === 'ADMIN' ? '/admin' : '/recruiter';
        navigate(destination, { replace: true });
      } catch {
        toast.error('Google login session expired. Please try again.');
        navigate('/auth', { replace: true });
      }
    };

    void completeLogin();
  }, [searchParams, navigate, setAuth]);

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center bg-slate-50">
      <div className="flex flex-col items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-indigo-600 flex items-center justify-center shadow-lg animate-pulse">
          <Loader2 size={26} className="text-white animate-spin" />
        </div>
        <p className="text-slate-600 text-sm font-medium">Signing you in...</p>
      </div>
    </div>
  );
}
