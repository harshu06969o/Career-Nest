/** All users can browse jobs. Recruiters manage their own postings and applicants. */
import { Router } from 'express';
import { requireRole, verifyToken } from '../middlewares/auth.middleware.js';
import {
  createJob,
  deleteJob,
  getAdminStats,
  getAllJobs,
  getJobById,
  getMyJobs,
  updateJob,
} from '../controllers/job.controller.js';
import { getJobApplicants, updateApplicationStatus } from '../controllers/application.controller.js';

const router = Router();
const recruiterOrAdmin = requireRole(['RECRUITER', 'ADMIN']);

router.get('/', verifyToken, getAllJobs);
router.post('/', verifyToken, recruiterOrAdmin, createJob);

// Register fixed paths first so Express never treats them as job IDs.
router.get('/my-postings', verifyToken, recruiterOrAdmin, getMyJobs);
router.get('/admin-stats', verifyToken, requireRole(['ADMIN']), getAdminStats);
router.get('/:jobId/applicants', verifyToken, recruiterOrAdmin, getJobApplicants);
router.patch('/applications/:id/status', verifyToken, recruiterOrAdmin, updateApplicationStatus);

router.get('/:id', verifyToken, getJobById);
router.patch('/:id', verifyToken, recruiterOrAdmin, updateJob);
router.delete('/:id', verifyToken, recruiterOrAdmin, deleteJob);

export default router;
