import express from 'express';
import {
  getAdminMe,
  getDashboardStats,
  getUsers,
  getUserDetail,
  getHandymen,
  getJobs,
  toggleUserBlock,
  verifyHandyman,
  decideVerification,
  setAdminRole,
  getAuditLogs,
  getPayments,
} from '../controllers/adminController.js';
import { listContactMessages, updateContactMessage } from '../controllers/contactController.js';
import { adminListDisputes, adminAssignDispute, adminResolveDispute } from '../controllers/disputeController.js';
import { authenticate, authorize, requirePermission } from '../middleware/auth.js';
import { PERMISSIONS as P } from '../config/permissions.js';

const router = express.Router();

// Every admin route requires an authenticated admin; each route then checks a specific permission.
router.use(authenticate);
router.use(authorize('admin'));

router.get('/me', getAdminMe);
router.get('/dashboard/stats', requirePermission(P.DASHBOARD_READ), getDashboardStats);

router.get('/users', requirePermission(P.USERS_READ), getUsers);
router.get('/users/:userId', requirePermission(P.USERS_READ), getUserDetail);
router.put('/users/:userId/block', requirePermission(P.USERS_SUSPEND), toggleUserBlock);
router.put('/users/:userId/admin-role', requirePermission(P.USERS_MANAGE_ROLES), setAdminRole);

router.get('/handymen', requirePermission(P.PROVIDERS_READ), getHandymen);
router.put('/handymen/:handymanId/verification', requirePermission(P.PROVIDERS_VERIFY), decideVerification);
router.put('/handymen/:handymanId/verify', requirePermission(P.PROVIDERS_VERIFY), verifyHandyman); // legacy

router.get('/jobs', requirePermission(P.JOBS_READ), getJobs);
router.get('/payments', requirePermission(P.PAYMENTS_READ), getPayments);
router.get('/audit-logs', requirePermission(P.AUDIT_READ), getAuditLogs);

router.get('/contact-messages', requirePermission(P.SUPPORT_INBOX), listContactMessages);
router.patch('/contact-messages/:id', requirePermission(P.SUPPORT_INBOX), updateContactMessage);

router.get('/disputes', requirePermission(P.DISPUTES_READ), adminListDisputes);
router.put('/disputes/:id/assign', requirePermission(P.DISPUTES_MANAGE), adminAssignDispute);
router.put('/disputes/:id/resolve', requirePermission(P.DISPUTES_MANAGE), adminResolveDispute);

export default router;
