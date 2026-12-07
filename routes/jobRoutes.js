import express from 'express';
import {
  createJob,
  getCustomerJobs,
  getHandymanJobs,
  acceptJob,
  rejectJob,
  updateJobStatus,
  getJobById,
  cancelJob,
  confirmCompletion,
  reportIssue,
} from '../controllers/jobController.js';
import { authenticate, authorize } from '../middleware/auth.js';

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// Customer routes (providers may also book other providers)
router.post('/', authorize('customer', 'handyman'), createJob);
router.get('/customer/my-jobs', authorize('customer', 'handyman', 'admin'), getCustomerJobs);
router.put('/:jobId/cancel', authorize('customer', 'handyman'), cancelJob);
router.put('/:jobId/confirm-completion', authorize('customer', 'handyman'), confirmCompletion);
router.put('/:jobId/report-issue', authorize('customer', 'handyman'), reportIssue);

// Provider routes
router.get('/handyman/my-jobs', authorize('handyman'), getHandymanJobs);
router.put('/:jobId/accept', authorize('handyman'), acceptJob);
router.put('/:jobId/reject', authorize('handyman'), rejectJob);
router.put('/:jobId/status', authorize('handyman'), updateJobStatus);

// Common routes (ownership checked in the controller)
router.get('/:jobId', getJobById);

export default router;
