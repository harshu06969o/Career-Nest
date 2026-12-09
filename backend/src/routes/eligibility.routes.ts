/**
 * ============================================================================
 * ELIGIBILITY ROUTER (eligibility.routes.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Defines protected HTTP endpoints for student algorithmic job matching
 *   and application submissions.
 * - Enforces role-based security requiring role 'STUDENT'.
 * 
 * ARCHITECTURAL CONTEXT:
 * - Both endpoints leverage our zero-token in-memory algorithmic scoring engine.
 * - `GET /matches`: Evaluates all active jobs against the student's skills
 *   and returns a personalized, sorted feed.
 * - `POST /apply/:jobId`: Evaluates candidate eligibility against the 50% threshold,
 *   records the application in PostgreSQL, invalidates cache, and alerts the recruiter.
 * 
 * CONNECTS TO:
 * - Auth Middleware (`../middlewares/auth.middleware.js`): verifyToken, requireRole
 * - Eligibility Controller (`../controllers/eligibility.controller.js`): Business handlers
 * ============================================================================
 */

import { Router } from 'express';
import { verifyToken, requireRole } from '../middlewares/auth.middleware.js';
import { checkAndApply, getStudentMatches } from '../controllers/eligibility.controller.js';

const router = Router();

// ============================================================================
// STUDENT ELIGIBILITY & APPLICATION ENDPOINTS (STUDENT ROLE ONLY)
// ============================================================================

/**
 * POST /api/eligibility/apply/:jobId
 * Evaluates candidate eligibility and records an application for the specified job.
 * Enforces the 50% minimum match score gate.
 */
router.post(
  '/apply/:jobId',
  verifyToken,
  requireRole(['STUDENT']),
  checkAndApply
);

/**
 * GET /api/eligibility/matches
 * Returns all active jobs sorted descending by personalized compatibility score.
 * Powers the "Job Matches" recommendations card on the student dashboard.
 */
router.get(
  '/matches',
  verifyToken,
  requireRole(['STUDENT']),
  getStudentMatches
);

export default router;
