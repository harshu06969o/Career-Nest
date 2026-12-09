/**
 * ============================================================================
 * ROLE-BASED PROTECTED ROUTE GUARD (ProtectedRoute.tsx)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Implements a client-side navigation security guard for React Router.
 * - Enforces two security checkpoints before rendering private pages:
 *   1. Authentication Gate: Checks `isAuth`. If the user is not logged in,
 *      redirects them to the home page (`/`).
 *   2. Role-Based Access Control (RBAC) Gate: If `allowedRoles` is specified,
 *      ensures the user's role is in the list. If unauthorized (e.g., a student
 *      typing `/recruiter` in the address bar), redirects them to their own dashboard.
 * - If all checks pass, renders child routes via React Router's `<Outlet />`.
 * 
 * USAGE IN ROUTER (App.tsx):
 * ```tsx
 * <Route element={<ProtectedRoute allowedRoles={['STUDENT']} />}>
 *   <Route path="/student" element={<StudentDashboard />} />
 * </Route>
 * ```
 * 
 * CONNECTS TO:
 * - Auth Store (`../store/authStore.ts`): Reads `isAuth` and `user.role`
 * - React Router (`react-router-dom`): `<Navigate />` and `<Outlet />`
 * ============================================================================
 */

import { Navigate, Outlet } from 'react-router-dom';
import { useAuthStore, type Role } from '../store/authStore';

interface ProtectedRouteProps {
  allowedRoles?: Role[];
}

export default function ProtectedRoute({ allowedRoles }: ProtectedRouteProps) {
  const { isAuth, user } = useAuthStore();

  // Check 1: User must be authenticated
  if (!isAuth) {
    return <Navigate to="/" replace />;
  }

  // Check 2: User must have an authorized role
  if (allowedRoles && user && !allowedRoles.includes(user.role)) {
    // Redirect unauthorized user to their respective home dashboard
    const fallback = user.role === 'STUDENT' ? '/student' : '/recruiter';
    return <Navigate to={fallback} replace />;
  }

  // All checks passed: Render the protected page
  return <Outlet />;
}
