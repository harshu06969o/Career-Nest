/** Protect profile and resume endpoints before processing multipart uploads. */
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
const student = requireRole(['STUDENT']);
const recruiter = requireRole(['RECRUITER']);

router.get('/profile', verifyToken, student, getProfile);
router.put('/profile', verifyToken, student, updateProfile);
router.get('/resume-signature', verifyToken, student, getResumeUploadSignature);
router.get('/resume-status/:jobId', verifyToken, student, getResumeStatus);
router.post('/resume', verifyToken, student, uploadResumeOptional, uploadResume);

router.get('/recruiter-profile', verifyToken, recruiter, getRecruiterProfile);
router.put('/recruiter-profile', verifyToken, recruiter, updateRecruiterProfile);

export default router;
