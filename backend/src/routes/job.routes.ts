/**
 * ============================================================================
 * JOB & APPLICANT ROUTER (job.routes.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Defines HTTP endpoints for job lifecycle management:
 *   * Job creation & deletion (Recruiters & Admins)
 *   * Job listing & feed browsing (Students, Recruiters, Admins)
 *   * Recruiter-specific postings retrieval
 *   * Candidate application review & status transitions (Shortlist / Reject)
 *   * Platform-wide metrics for Admin Dashboard
 * 
 * ⚠️ CRITICAL EXPRESS ROUTING CONCEPT (ROUTE DECLARATION ORDER):
 * In Express, routes are evaluated in the EXACT order they are registered:
 * - Static literal paths like `/my-postings` and `/admin-stats` MUST be declared
 *   BEFORE parameterized paths like `/:id` or `/:jobId/applicants`.
 * - If `/:id` were declared first, a request to `/my-postings` would mistakenly match
 *   `/:id` with `req.params.id = "my-postings"`, causing a database lookup failure!
 * 
 * CONNECTS TO:
 * - Auth Middleware (`../middlewares/auth.middleware.js`): verifyToken, requireRole
 * - Job Controller (`../controllers/job.controller.js`): Controller logic handlers
 * ============================================================================
 */

import { Router } from 'express';
import { verifyToken, requireRole } from '../middlewares/auth.middleware.js';
import {
  createJob,
  getAllJobs,
  getJobById,
  getMyJobs,
  getJobApplicants,
  updateJob,
  deleteJob,
  getAdminStats,
  updateApplicationStatus,
} from '../controllers/job.controller.js';

const router = Router();

// ============================================================================
// 1. PUBLIC / SHARED AUTHENTICATED ENDPOINTS
// ============================================================================

/**
 * GET /api/jobs
 * Retrieves all active job postings for the student discovery feed.
 * Accelerated by Redis Cache-Aside layer.
 */
router.get(
  '/',
  verifyToken,
  getAllJobs
);

/**
 * POST /api/jobs
 * Creates a new job posting and extracts skills via Google Gemini AI.
 * Restricted to RECRUITER and ADMIN roles.
 */
router.post(
  '/',
  verifyToken,
  requireRole(['RECRUITER', 'ADMIN']),
  createJob
);

// ============================================================================
// 2. STATIC ROUTES (MUST BE DECLARED BEFORE PARAMETERIZED /:id ROUTES)
// ============================================================================

/**
 * GET /api/jobs/my-postings
 * Retrieves only the job postings created by the authenticated recruiter.
 * Strict per-user isolation prevents cross-recruiter data exposure.
 */
router.get(
  '/my-postings',
  verifyToken,
  requireRole(['RECRUITER', 'ADMIN']),
  getMyJobs
);

/**
 * GET /api/jobs/admin-stats
 * Real-time platform metrics (total students, total jobs, total applications).
 * Restricted strictly to ADMIN role.
 */
router.get(
  '/admin-stats',
  verifyToken,
  requireRole(['ADMIN']),
  getAdminStats
);

// ============================================================================
// 3. APPLICATION WORKFLOW & CANDIDATE REVIEW
// ============================================================================

/**
 * GET /api/jobs/:jobId/applicants
 * Retrieves all candidates who applied to a specific job posting,
 * ranked by algorithmic match score descending.
 */
router.get(
  '/:jobId/applicants',
  verifyToken,
  requireRole(['RECRUITER', 'ADMIN']),
  getJobApplicants
);

/**
 * PATCH /api/jobs/applications/:id/status
 * Updates candidate application status (PENDING, SHORTLISTED, REJECTED).
 * Shortlisting automatically provisions a 1-on-1 chat conversation and notifies student.
 */
router.patch(
  '/applications/:id/status',
  verifyToken,
  requireRole(['RECRUITER', 'ADMIN']),
  updateApplicationStatus
);

// ============================================================================
// 4. PARAMETERIZED JOB ACTIONS
// ============================================================================

/**
 * GET /api/jobs/:id
 * Retrieves a single job posting (Redis cache-aside backed).
 */
router.get(
  '/:id',
  verifyToken,
  getJobById
);

/**
 * PATCH /api/jobs/:id
 * Updates a job posting and invalidates cached job feed entries.
 * Restricted to the job owner or an ADMIN.
 */
router.patch(
  '/:id',
  verifyToken,
  requireRole(['RECRUITER', 'ADMIN']),
  updateJob
);

/**
 * DELETE /api/jobs/:id
 * Deletes a job posting and evicts stale cache records in Redis.
 * Restricted to the job owner or an ADMIN.
 */
router.delete(
  '/:id',
  verifyToken,
  requireRole(['RECRUITER', 'ADMIN']),
  deleteJob
);

export default router;
