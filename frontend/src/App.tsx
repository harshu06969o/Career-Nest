/**
 * Map each URL to a page.
 * The layout stays mounted while React loads the requested page.
 */
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import Landing from './pages/Landing';

const Auth = lazy(() => import('./pages/Auth'));
const OAuthCallback = lazy(() => import('./pages/OAuthCallback'));
const AuthSetup = lazy(() => import('./pages/AuthSetup'));
const StudentDashboard = lazy(() => import('./pages/student/Dashboard'));
const RecruiterDashboard = lazy(() => import('./pages/recruiter/Dashboard'));
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard'));

// Suspense shows the loading text only where the requested page will appear.
function PageOutlet() {
  return (
    <Suspense fallback={<div role="status" className="text-center">Loading…</div>}>
      <Outlet />
    </Suspense>
  );
}

export default function App() {
  const { isAuth, user } = useAuthStore();

  function dashboardPath() {
    if (user?.role === 'STUDENT') return '/student';
    if (user?.role === 'ADMIN') return '/admin';
    return '/recruiter';
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route element={<PageOutlet />}>
            <Route path="/" element={<Landing />} />
            <Route path="/auth" element={isAuth ? <Navigate to={dashboardPath()} replace /> : <Auth />} />
            <Route path="/auth/callback" element={<OAuthCallback />} />
            <Route path="/auth/setup" element={<AuthSetup />} />

            <Route element={<ProtectedRoute allowedRoles={['STUDENT']} />}>
              <Route path="/student" element={<StudentDashboard />} />
            </Route>
            <Route element={<ProtectedRoute allowedRoles={['RECRUITER', 'ADMIN']} />}>
              <Route path="/recruiter" element={<RecruiterDashboard />} />
            </Route>
            <Route element={<ProtectedRoute allowedRoles={['ADMIN']} />}>
              <Route path="/admin" element={<AdminDashboard />} />
            </Route>
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
