/**
 * ============================================================================
 * STUDENT & RECRUITER ROUTER (student.routes.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Defines protected HTTP routes for student profiles, recruiter profiles,
 *   and resume PDF uploads.
 * - Enforces role-based access control (RBAC):
 *   * Student routes require role 'STUDENT'
 *   * Recruiter routes require role 'RECRUITER'
 * - Chains multipart upload middleware (`uploadResumeSingle`) for resume uploads.
 * 
 * MIDDLEWARE EXECUTION PIPELINE FOR RESUME UPLOAD:
 * 1. `verifyToken`: Decodes & validates JWT, attaches user context to `req.user`.
 * 2. `requireRole(['STUDENT'])`: Ensures only students can upload resumes.
 * 3. `uploadResumeSingle`: Inspects PDF MIME type, verifies <= 5MB limit,
 *    and streams the file buffer to Cloudinary.
 * 4. `uploadResume`: Controller saves URL to DB, enqueues BullMQ job, responds 202.
 * 
 * CONNECTS TO:
 * - Auth Middleware (`../middlewares/auth.middleware.js`): verifyToken, requireRole
 * - Upload Middleware (`../middlewares/upload.middleware.js`): uploadResumeSingle
 * - Student Controller (`../controllers/student.controller.js`): Handler implementations
 * ============================================================================
 */

import { Router } from 'express';
import { verifyToken, requireRole } from '../middlewares/auth.middleware.js';
import { uploadResumeOptional } from '../middlewares/upload.middleware.js';
import { 
  getResumeUploadSignature,
  getResumeStatus,
  uploadResume, 
  getProfile, 
  updateProfile, 
  getRecruiterProfile, 
  updateRecruiterProfile 
} from '../controllers/student.controller.js';

const router = Router();

// ============================================================================
// 1. STUDENT PROFILE ROUTES (STUDENT ONLY)
// ============================================================================

/**
 * GET /api/student/profile
 * Retrieves the authenticated student's profile details (skills, CGPA, college).
 */
router.get(
  '/profile',
  verifyToken,
  requireRole(['STUDENT']),
  getProfile
);

/**
 * PUT /api/student/profile
 * Updates basic academic details (first/last name, college, CGPA, years of experience).
 */
router.put(
  '/profile',
  verifyToken,
  requireRole(['STUDENT']),
  updateProfile
);

/**
 * GET /api/student/resume-signature
 * Issues a signed Cloudinary upload signature so clients can upload directly to Cloudinary CDN.
 */
router.get(
  '/resume-signature',
  verifyToken,
  requireRole(['STUDENT']),
  getResumeUploadSignature
);

/**
 * GET /api/student/resume-status/:jobId
 * Returns live BullMQ processing status for a specific student resume job.
 */
router.get(
  '/resume-status/:jobId',
  verifyToken,
  requireRole(['STUDENT']),
  getResumeStatus
);

/**
 * POST /api/student/resume
 * Enqueues background Gemini AI resume parsing from direct Cloudinary metadata or multipart PDF.
 */
router.post(
  '/resume',
  verifyToken,
  requireRole(['STUDENT']),
  uploadResumeOptional,
  uploadResume
);

// ============================================================================
// 2. RECRUITER PROFILE ROUTES (RECRUITER ONLY)
// ============================================================================

/**
 * GET /api/student/recruiter-profile
 * Retrieves company profile details for the authenticated recruiter.
 */
router.get(
  '/recruiter-profile',
  verifyToken,
  requireRole(['RECRUITER']),
  getRecruiterProfile
);

/**
 * PUT /api/student/recruiter-profile
 * Updates company profile details (companyName, designation).
 */
router.put(
  '/recruiter-profile',
  verifyToken,
  requireRole(['RECRUITER']),
  updateRecruiterProfile
);

export default router;
