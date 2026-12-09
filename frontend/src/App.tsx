/**
 * ============================================================================
 * ROOT CLIENT ROUTER (App.tsx)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Configures client-side routing for the Single Page Application (SPA).
 * - Implements role-based access control (RBAC) via nested `<ProtectedRoute>` wrappers:
 *   * `/student` is strictly accessible to students.
 *   * `/recruiter` is accessible to recruiters and admins.
 *   * `/admin` is strictly accessible to admins.
 * - Handles public routes (`/`, `/auth`, `/auth/callback`, `/auth/setup`).
 * - Automatically redirects logged-in users away from `/auth` to their respective dashboards.
 * - Captures invalid paths via a catch-all wildcard (`*`) and redirects to `/`.
 * 
 * ROUTING ARCHITECTURE:
 * 1. `<BrowserRouter>`: Enables HTML5 History API navigation without full-page reloads.
 * 2. `<Layout>`: Shared application shell (navigation bar, notification bell, live chat drawer).
 * 3. `<ProtectedRoute>`: Guard component that inspects Zustand auth state (`isAuth`, `user.role`).
 * 
 * CONNECTS TO:
 * - Auth Store (`./store/authStore`): Reads user authentication status and role
 * - Layout Shell (`./components/Layout`): Persistent header & drawer wrapper
 * - Protected Route Guard (`./components/ProtectedRoute`): Security gatekeeper
 * ============================================================================
 */

import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import Landing from './pages/Landing';
import Auth from './pages/Auth';
import OAuthCallback from './pages/OAuthCallback';
import AuthSetup from './pages/AuthSetup';
import StudentDashboard from './pages/student/Dashboard';
import RecruiterDashboard from './pages/recruiter/Dashboard';
import AdminDashboard from './pages/admin/Dashboard';

export default function App() {
  const { isAuth, user } = useAuthStore();

  /**
   * Helper function to determine where a logged-in user should land.
   */
  const getDashboardPath = (): string => {
    if (user?.role === 'STUDENT') return '/student';
    if (user?.role === 'ADMIN') return '/admin';
    return '/recruiter';
  };

  return (
    <BrowserRouter>
      <Routes>
        {/* Shared Layout wraps all application pages */}
        <Route element={<Layout />}>
          
          {/* 1. PUBLIC MARKETING LANDING PAGE */}
          <Route path="/" element={<Landing />} />

          {/* 2. AUTHENTICATION (LOGIN / SIGNUP) PAGE */}
          {/* If the user is already authenticated, redirect them directly to their dashboard */}
          <Route
            path="/auth"
            element={
              isAuth ? <Navigate to={getDashboardPath()} replace /> : <Auth />
            }
          />

          {/* 3. GOOGLE OAUTH HANDSHAKE & ONBOARDING ROUTES */}
          <Route path="/auth/callback" element={<OAuthCallback />} />
          <Route path="/auth/setup" element={<AuthSetup />} />

          {/* 4. PROTECTED APPLICATION ROUTES (REQUIRES VALID LOGIN) */}
          <Route element={<ProtectedRoute />}>
            
            {/* Student Dashboard (Role: STUDENT) */}
            <Route element={<ProtectedRoute allowedRoles={['STUDENT']} />}>
              <Route path="/student" element={<StudentDashboard />} />
            </Route>

            {/* Recruiter Dashboard (Role: RECRUITER or ADMIN) */}
            <Route element={<ProtectedRoute allowedRoles={['RECRUITER', 'ADMIN']} />}>
              <Route path="/recruiter" element={<RecruiterDashboard />} />
            </Route>

            {/* Admin Dashboard (Role: ADMIN) */}
            <Route element={<ProtectedRoute allowedRoles={['ADMIN']} />}>
              <Route path="/admin" element={<AdminDashboard />} />
            </Route>

          </Route>
        </Route>

        {/* 5. CATCH-ALL WILDCARD (REDIRECTS UNKNOWN ROUTES TO HOME) */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
