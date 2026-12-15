/**
 * Redirect visitors who cannot view a page.
 * The API checks permissions again for every protected request.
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
