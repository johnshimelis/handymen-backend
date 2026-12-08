import express from 'express';
import {
  createDispute,
  getMyDisputes,
  getDisputeForJob,
  getDispute,
  addComment,
  withdrawDispute,
} from '../controllers/disputeController.js';
import { authenticate } from '../middleware/auth.js';

const router = express.Router();

// Every route requires a signed-in user; the controller checks that the user
// is the job's customer or provider, or an admin with the disputes permission.
router.use(authenticate);
router.post('/', createDispute);
router.get('/mine', getMyDisputes);
router.get('/job/:jobId', getDisputeForJob);
router.get('/:id', getDispute);
router.post('/:id/comments', addComment);
router.post('/:id/withdraw', withdrawDispute);

export default router;
