import User from '../models/User.js';
import Handyman from '../models/Handyman.js';
import ContactMessage from '../models/ContactMessage.js';
import Dispute from '../models/Dispute.js';
import Job from '../models/Job.js';
import Payment from '../models/Payment.js';
import AuditLog from '../models/AuditLog.js';
import Notification from '../models/Notification.js';
import mongoose from 'mongoose';
import { recordAudit } from '../services/auditLog.js';
import { ACTIVE_STATUSES, JOB_STATUSES } from '../services/jobStateMachine.js';
import {
  VERIFICATION_STATUSES,
  REASON_REQUIRED,
  getVerificationStatus,
  canAdminTransition,
  allowedAdminDecisions,
  setVerificationStatus,
} from '../services/providerVerification.js';
import { ADMIN_ROLE_NAMES, effectiveAdminRole, permissionsFor } from '../config/permissions.js';
import { serverError, badRequest, notFound, isValidObjectId, parsePagination, escapeRegex } from '../utils/http.js';

const USER_ADMIN_FIELDS = 'fullName phoneNumber email role adminRole isVerified isActive isBlocked blockReason blockedAt profilePhoto createdAt updatedAt';

const readReason = (body, { required = false, min = 5 } = {}) => {
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (required && reason.length < min) return { error: `A reason of at least ${min} characters is required` };
  if (reason.length > 2000) return { error: 'Reason must be 2000 characters or fewer' };
  return { reason: reason || undefined };
};

/**
 * GET /admin/me — the calling admin's effective role and permissions (drives UI; never trusted for access).
 */
export const getAdminMe = (req, res) => {
  res.status(200).json({
    success: true,
    admin: {
      id: req.user._id,
      fullName: req.user.fullName,
      adminRole: effectiveAdminRole(req.user),
      permissions: permissionsFor(req.user),
    },
  });
};

/**
 * GET /admin/dashboard/stats — all figures computed from the database.
 */
export const getDashboardStats = async (req, res) => {
  try {
    const [
      totalUsers,
      totalCustomers,
      totalHandymen,
      blockedUsers,
      totalHandymanProfiles,
      verifiedHandymen,
      activeHandymen,
      pendingVerification,
      totalJobs,
      completedJobs,
      cancelledJobs,
      activeJobs,
      openIssueReports,
      paymentAgg,
      openSupport,
      jobsByDay,
      activeDisputes,
      unassignedDisputes,
    ] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ role: 'customer' }),
      User.countDocuments({ role: 'handyman' }),
      User.countDocuments({ isBlocked: true }),
      Handyman.countDocuments(),
      Handyman.countDocuments({ isVerified: true }),
      Handyman.countDocuments({ isActive: true }),
      Handyman.countDocuments({
        $or: [
          { verificationStatus: { $in: ['SUBMITTED', 'UNDER_REVIEW'] } },
          { verificationStatus: { $exists: false }, isVerified: false },
        ],
      }),
      Job.countDocuments(),
      Job.countDocuments({ status: 'completed' }),
      Job.countDocuments({ status: 'cancelled' }),
      Job.countDocuments({ status: { $in: ACTIVE_STATUSES } }),
      Job.countDocuments({ 'customerIssueReport.reportedAt': { $exists: true } }),
      Payment.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            amount: { $sum: '$amount' },
            commission: { $sum: '$commission' },
            providerEarning: { $sum: '$handymanEarning' },
          },
        },
      ]),
      ContactMessage.countDocuments({ status: { $in: ['new', 'in_progress'] } }),
      Job.aggregate([
        { $match: { createdAt: { $gte: new Date(Date.now() - 13 * 24 * 60 * 60 * 1000 - (Date.now() % (24 * 60 * 60 * 1000))) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
      ]),
      Dispute.countDocuments({ active: true }),
      Dispute.countDocuments({ active: true, assignedTo: { $exists: false } }),
    ]);

    // Fill the last 14 days (UTC) so the chart has a bar for every day.
    const dayCounts = Object.fromEntries(jobsByDay.map((d) => [d._id, d.count]));
    const last14Days = Array.from({ length: 14 }, (_, i) => {
      const d = new Date(Date.now() - (13 - i) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return { date: d, count: dayCounts[d] || 0 };
    });

    const byStatus = Object.fromEntries(paymentAgg.map((p) => [p._id, p]));
    const completed = byStatus.completed || { count: 0, amount: 0, commission: 0, providerEarning: 0 };
    const pending = byStatus.pending || { count: 0, amount: 0, commission: 0, providerEarning: 0 };
    const round2 = (n) => Math.round(n * 100) / 100;

    res.status(200).json({
      success: true,
      stats: {
        users: { total: totalUsers, customers: totalCustomers, handymen: totalHandymen, blocked: blockedUsers },
        handymen: { total: totalHandymanProfiles, verified: verifiedHandymen, active: activeHandymen, pendingVerification },
        jobs: { total: totalJobs, completed: completedJobs, cancelled: cancelledJobs, active: activeJobs, openIssueReports, last14Days },
        support: { open: openSupport },
        disputes: { active: activeDisputes, unassigned: unassignedDisputes },
        revenue: {
          currency: 'ETB',
          // Backward-compatible fields
          totalCommission: round2(completed.commission),
          totalPayments: completed.count,
          // Recorded settlement figures (internal records, not gateway-confirmed transfers)
          settledVolume: round2(completed.amount),
          settledProviderEarnings: round2(completed.providerEarning),
          outstandingRecords: pending.count,
          outstandingVolume: round2(pending.amount),
        },
      },
    });
  } catch (error) {
    return serverError(res, error, 'Failed to get dashboard stats', 'getDashboardStats');
  }
};

/**
 * GET /admin/users?role=&q=&blocked=&page=&limit=
 */
export const getUsers = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const query = {};
    if (['customer', 'handyman', 'admin'].includes(req.query.role)) query.role = req.query.role;
    if (req.query.blocked === 'true') query.isBlocked = true;
    if (req.query.blocked === 'false') query.isBlocked = { $ne: true };
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const rx = new RegExp(escapeRegex(req.query.q.trim().slice(0, 100)), 'i');
      query.$or = [{ fullName: rx }, { email: rx }, { phoneNumber: rx }];
    }

    const [users, total] = await Promise.all([
      User.find(query).select(USER_ADMIN_FIELDS).sort({ createdAt: -1 }).skip(skip).limit(limit),
      User.countDocuments(query),
    ]);

    res.status(200).json({ success: true, count: users.length, total, page, pages: Math.ceil(total / limit), users });
  } catch (error) {
    return serverError(res, error, 'Failed to get users', 'getUsers');
  }
};

/**
 * GET /admin/users/:userId — account detail with provider profile, job counts and audit history.
 */
export const getUserDetail = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) return notFound(res, 'User not found');

    const user = await User.findById(userId).select(USER_ADMIN_FIELDS);
    if (!user) return notFound(res, 'User not found');

    const handyman = await Handyman.findOne({ userId }).select('-__v');
    const [jobsAsCustomer, jobsAsProvider, audit] = await Promise.all([
      Job.countDocuments({ customerId: userId }),
      handyman ? Job.countDocuments({ handymanId: handyman._id }) : 0,
      AuditLog.find({ $or: [{ targetId: user._id }, ...(handyman ? [{ targetId: handyman._id }] : [])] })
        .sort({ createdAt: -1 })
        .limit(50)
        .populate('actor', 'fullName email'),
    ]);

    res.status(200).json({
      success: true,
      user,
      handyman: handyman ? { ...handyman.toObject(), verificationStatus: getVerificationStatus(handyman) } : null,
      jobs: { asCustomer: jobsAsCustomer, asProvider: jobsAsProvider },
      audit,
    });
  } catch (error) {
    return serverError(res, error, 'Failed to get user', 'getUserDetail');
  }
};

/**
 * GET /admin/handymen?verified=&active=&status=&q=&page=&limit=
 */
export const getHandymen = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const query = {};
    if (req.query.verified !== undefined) query.isVerified = req.query.verified === 'true';
    if (req.query.active !== undefined) query.isActive = req.query.active === 'true';
    if (VERIFICATION_STATUSES.includes(req.query.status)) {
      // Older documents have no verificationStatus; treat them by isVerified.
      if (req.query.status === 'APPROVED') {
        query.$or = [{ verificationStatus: 'APPROVED' }, { verificationStatus: { $exists: false }, isVerified: true }];
      } else if (req.query.status === 'SUBMITTED') {
        query.$or = [{ verificationStatus: 'SUBMITTED' }, { verificationStatus: { $exists: false }, isVerified: false }];
      } else {
        query.verificationStatus = req.query.status;
      }
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const rx = new RegExp(escapeRegex(req.query.q.trim().slice(0, 100)), 'i');
      const userIds = await User.find({ $or: [{ fullName: rx }, { phoneNumber: rx }, { email: rx }] }).distinct('_id');
      const textMatch = { $or: [{ userId: { $in: userIds } }, { skillCategories: rx }, { 'location.areaName': rx }] };
      Object.assign(query, query.$or ? { $and: [{ $or: query.$or }, textMatch] } : textMatch);
      if (query.$and) delete query.$or;
    }

    const [handymen, total] = await Promise.all([
      Handyman.find(query)
        .populate('userId', 'fullName phoneNumber email profilePhoto isBlocked')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Handyman.countDocuments(query),
    ]);

    res.status(200).json({
      success: true,
      count: handymen.length,
      total,
      page,
      pages: Math.ceil(total / limit),
      handymen: handymen.map((h) => {
        const status = getVerificationStatus(h);
        return { ...h.toObject(), verificationStatus: status, allowedDecisions: allowedAdminDecisions(status) };
      }),
    });
  } catch (error) {
    return serverError(res, error, 'Failed to get handymen', 'getHandymen');
  }
};

/**
 * GET /admin/jobs?status=&issues=true&q=&page=&limit=
 */
export const getJobs = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const query = {};
    if (JOB_STATUSES.includes(req.query.status)) query.status = req.query.status;
    if (req.query.issues === 'true') query['customerIssueReport.reportedAt'] = { $exists: true };
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const rx = new RegExp(escapeRegex(req.query.q.trim().slice(0, 100)), 'i');
      query.$or = [{ jobId: rx }, { category: rx }, { description: rx }, { 'location.areaName': rx }];
    }

    const [jobs, total] = await Promise.all([
      Job.find(query)
        .populate('customerId', 'fullName phoneNumber')
        .populate({ path: 'handymanId', select: 'userId', populate: { path: 'userId', select: 'fullName phoneNumber' } })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Job.countDocuments(query),
    ]);

    res.status(200).json({ success: true, count: jobs.length, total, page, pages: Math.ceil(total / limit), jobs });
  } catch (error) {
    return serverError(res, error, 'Failed to get jobs', 'getJobs');
  }
};

/**
 * PUT /admin/users/:userId/block  { isBlocked: boolean, reason?: string }
 * Blocking requires a reason. Blocking a provider also hides their public profile.
 */
export const toggleUserBlock = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) return notFound(res, 'User not found');
    if (typeof req.body.isBlocked !== 'boolean') return badRequest(res, 'isBlocked must be true or false');
    const isBlocked = req.body.isBlocked;

    if (String(userId) === String(req.user._id)) {
      return badRequest(res, 'You cannot block your own account');
    }

    const { error, reason } = readReason(req.body, { required: isBlocked });
    if (error) return badRequest(res, error);

    const user = await User.findById(userId).select(USER_ADMIN_FIELDS);
    if (!user) return notFound(res, 'User not found');

    if (user.role === 'admin' && effectiveAdminRole(req.user) !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Only a super admin can block another admin' });
    }

    const before = { isBlocked: user.isBlocked, blockReason: user.blockReason };
    user.isBlocked = isBlocked;
    user.blockReason = isBlocked ? reason : undefined;
    user.blockedAt = isBlocked ? new Date() : undefined;
    await user.save();

    await Handyman.updateOne({ userId: user._id }, { $set: { isActive: !isBlocked } });

    await recordAudit(req, {
      action: isBlocked ? 'user.block' : 'user.unblock',
      targetType: 'User',
      targetId: user._id,
      reason,
      before,
      after: { isBlocked: user.isBlocked, blockReason: user.blockReason },
    });

    res.status(200).json({ success: true, message: `User ${isBlocked ? 'blocked' : 'unblocked'} successfully`, user });
  } catch (error) {
    return serverError(res, error, 'Failed to update user status', 'toggleUserBlock');
  }
};

/**
 * PUT /admin/handymen/:handymanId/verification  { status, reason?, note? }
 * Records a verification decision. `note` is shown to the provider; `reason` is
 * kept in the audit log. Rejections, suspensions and information requests need a reason.
 */
export const decideVerification = async (req, res) => {
  try {
    const { handymanId } = req.params;
    if (!isValidObjectId(handymanId)) return notFound(res, 'Handyman not found');
    const { status } = req.body;
    if (!VERIFICATION_STATUSES.includes(status)) return badRequest(res, 'Invalid verification status');

    const { error, reason } = readReason(req.body, { required: REASON_REQUIRED.includes(status) });
    if (error) return badRequest(res, error);
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 2000) : undefined;

    const handyman = await Handyman.findById(handymanId);
    if (!handyman) return notFound(res, 'Handyman not found');

    const from = getVerificationStatus(handyman);
    if (!canAdminTransition(from, status)) {
      return res.status(409).json({
        success: false,
        message: `Cannot move a provider from ${from} to ${status}`,
        allowedDecisions: allowedAdminDecisions(from),
      });
    }

    // Optimistic concurrency: fail if another admin changed the status since we loaded it.
    handyman.$where = handyman.verificationStatus
      ? { verificationStatus: handyman.verificationStatus }
      : { verificationStatus: { $exists: false } };
    setVerificationStatus(handyman, status, note ?? (REASON_REQUIRED.includes(status) ? reason : ''));
    try {
      await handyman.save();
    } catch (saveError) {
      if (saveError instanceof mongoose.Error.DocumentNotFoundError || saveError instanceof mongoose.Error.VersionError) {
        return res.status(409).json({ success: false, message: 'Another administrator updated this provider. Please refresh.' });
      }
      throw saveError;
    }

    await recordAudit(req, {
      action: `provider.verification.${status.toLowerCase()}`,
      targetType: 'Handyman',
      targetId: handyman._id,
      reason,
      before: { verificationStatus: from },
      after: { verificationStatus: status, note: handyman.verificationNote },
    });

    const copy = {
      UNDER_REVIEW: ['Verification in review', 'Our team is reviewing your provider profile.'],
      APPROVED: ['You are verified ✅', 'Your provider profile has been approved.'],
      REJECTED: ['Verification not approved', handyman.verificationNote || 'Your application was not approved.'],
      ADDITIONAL_INFORMATION_REQUIRED: ['More information needed', handyman.verificationNote || 'Please update your profile and resubmit.'],
      SUSPENDED: ['Verification suspended', handyman.verificationNote || 'Your verification has been suspended.'],
    }[status];
    if (copy) {
      await Notification.create({ recipient: handyman.userId, type: 'system', title: copy[0], message: copy[1], data: { verificationStatus: status } });
    }

    await handyman.populate('userId', 'fullName phoneNumber');
    res.status(200).json({
      success: true,
      message: `Provider moved to ${status}`,
      handyman: { ...handyman.toObject(), allowedDecisions: allowedAdminDecisions(status) },
    });
  } catch (error) {
    return serverError(res, error, 'Failed to update verification', 'decideVerification');
  }
};

/**
 * PUT /admin/handymen/:handymanId/verify  { isVerified }  (legacy, used by existing clients)
 * Maps onto the verification workflow: true -> APPROVED, false -> SUSPENDED (if approved).
 */
export const verifyHandyman = async (req, res) => {
  if (typeof req.body.isVerified !== 'boolean') return badRequest(res, 'isVerified must be true or false');
  const handyman = isValidObjectId(req.params.handymanId) ? await Handyman.findById(req.params.handymanId) : null;
  if (!handyman) return notFound(res, 'Handyman not found');
  const from = getVerificationStatus(handyman);
  if (req.body.isVerified) {
    req.body.status = 'APPROVED';
  } else {
    if (from !== 'APPROVED') return res.status(409).json({ success: false, message: 'Provider is not currently verified' });
    req.body.status = 'SUSPENDED';
    if (!req.body.reason) req.body.reason = 'Verification revoked by administrator (legacy action)';
  }
  if (req.body.isVerified && !canAdminTransition(from, 'APPROVED')) {
    return res.status(409).json({ success: false, message: `Cannot approve a provider in ${from}`, allowedDecisions: allowedAdminDecisions(from) });
  }
  return decideVerification(req, res);
};

/**
 * PUT /admin/users/:userId/admin-role  { adminRole, reason }  (SUPER_ADMIN only)
 */
export const setAdminRole = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) return notFound(res, 'User not found');
    const { adminRole } = req.body;
    if (!ADMIN_ROLE_NAMES.includes(adminRole)) return badRequest(res, 'Invalid admin role');
    const { error, reason } = readReason(req.body, { required: true });
    if (error) return badRequest(res, error);

    const user = await User.findById(userId).select(USER_ADMIN_FIELDS);
    if (!user) return notFound(res, 'User not found');
    if (user.role !== 'admin') return badRequest(res, 'User is not an admin. Use scripts/create-admin.js to grant admin access.');
    if (String(user._id) === String(req.user._id)) return badRequest(res, 'You cannot change your own admin role');

    const before = { adminRole: effectiveAdminRole(user) };
    user.adminRole = adminRole;
    await user.save();
    await recordAudit(req, { action: 'admin.role.change', targetType: 'User', targetId: user._id, reason, before, after: { adminRole } });

    res.status(200).json({ success: true, message: 'Admin role updated', user });
  } catch (error) {
    return serverError(res, error, 'Failed to update admin role', 'setAdminRole');
  }
};

/**
 * GET /admin/audit-logs?targetId=&action=&page=&limit=
 */
export const getAuditLogs = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    const query = {};
    if (isValidObjectId(req.query.targetId)) query.targetId = req.query.targetId;
    if (typeof req.query.action === 'string' && /^[a-z._]{1,80}$/.test(req.query.action)) {
      query.action = new RegExp(`^${escapeRegex(req.query.action)}`);
    }
    const [logs, total] = await Promise.all([
      AuditLog.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('actor', 'fullName email'),
      AuditLog.countDocuments(query),
    ]);
    res.status(200).json({ success: true, count: logs.length, total, page, pages: Math.ceil(total / limit), logs });
  } catch (error) {
    return serverError(res, error, 'Failed to get audit logs', 'getAuditLogs');
  }
};

/**
 * GET /admin/payments?status=&page=&limit=
 * Internal payment records (cash/manual settlement), read-only.
 */
export const getPayments = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const query = {};
    if (['pending', 'completed', 'refunded'].includes(req.query.status)) query.status = req.query.status;
    const [payments, total] = await Promise.all([
      Payment.find(query)
        .populate('customerId', 'fullName phoneNumber')
        .populate({ path: 'handymanId', select: 'userId', populate: { path: 'userId', select: 'fullName' } })
        .populate('jobId', 'jobId category status')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Payment.countDocuments(query),
    ]);
    res.status(200).json({ success: true, count: payments.length, total, page, pages: Math.ceil(total / limit), payments });
  } catch (error) {
    return serverError(res, error, 'Failed to get payments', 'getPayments');
  }
};
