/** Only students can see their matches and submit applications. */
import { Router } from 'express';
import { requireRole, verifyToken } from '../middlewares/auth.middleware.js';
import { checkAndApply, getStudentMatches } from '../controllers/eligibility.controller.js';

const router = Router();
const studentOnly = requireRole(['STUDENT']);

// Read left to right. Identify the caller, check their role, then run the application rules.
router.post('/apply/:jobId', verifyToken, studentOnly, checkAndApply);
router.get('/matches', verifyToken, studentOnly, getStudentMatches);

export default router;
