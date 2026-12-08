import mongoose from 'mongoose';
import Dispute, { DISPUTE_CATEGORIES, DISPUTE_OUTCOMES_REQUESTED, DISPUTE_RESOLUTIONS } from '../models/Dispute.js';
import Job from '../models/Job.js';
import User from '../models/User.js';
import { hasPermission, PERMISSIONS } from '../config/permissions.js';
import { recordAudit } from '../services/auditLog.js';
import {
  DisputeError,
  openDispute,
  providerUserIdFor,
  roleInDispute,
  viewFor,
  notifyDispute,
} from '../services/disputes.js';
import { serverError, badRequest, notFound, isValidObjectId, parsePagination } from '../utils/http.js';

const readText = (value, { min = 1, max = 2000 } = {}) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= min && text.length <= max ? text : null;
};

const handle = (res, error, message, context) => {
  if (error instanceof DisputeError) return res.status(error.status).json({ success: false, message: error.message });
  return serverError(res, error, message, context);
};

const populateDispute = (query) =>
  query
    .populate('job', 'jobId category description status price completedAt customerConfirmedAt')
    .populate('customer', 'fullName phoneNumber')
    .populate('provider', 'fullName phoneNumber')
    .populate('assignedTo', 'fullName')
    .populate('timeline.by', 'fullName')
    .populate('resolution.by', 'fullName');

/**
 * POST /disputes { jobId, category, description, requestedOutcome? }
 * The job's customer or provider reports a problem.
 */
export const createDispute = async (req, res) => {
  try {
    const { jobId } = req.body;
    if (!isValidObjectId(jobId)) return notFound(res, 'Job not found');
    const category = DISPUTE_CATEGORIES.includes(req.body.category) ? req.body.category : null;
    if (!category) return badRequest(res, 'Please choose what the problem is about');
    const requestedOutcome = req.body.requestedOutcome === undefined ? 'other' : req.body.requestedOutcome;
    if (!DISPUTE_OUTCOMES_REQUESTED.includes(requestedOutcome)) return badRequest(res, 'Invalid requested outcome');
    const description = readText(req.body.description, { min: 10 });
    if (!description) return badRequest(res, 'Please describe the problem (10–2000 characters)');

    const job = await Job.findById(jobId);
    if (!job) return notFound(res, 'Job not found');
    const providerUserId = await providerUserIdFor(job);
    const me = String(req.user._id);
    const role = String(job.customerId) === me ? 'customer' : String(providerUserId) === me ? 'provider' : null;
    if (!role) return notFound(res, 'Job not found');

    // A customer reporting a problem with finished, unconfirmed work also blocks
    // "confirm completion" — the same effect as the older report-issue endpoint.
    if (role === 'customer' && job.status === 'completed' && !job.customerConfirmedAt && !job.customerIssueReport?.reportedAt) {
      job.customerIssueReport = { reportedAt: new Date(), description };
      job.statusHistory.push({ from: 'completed', to: 'completed', at: new Date(), by: req.user._id, actor: 'customer', note: 'Customer reported an issue' });
      job.$where = { customerConfirmedAt: { $exists: false } };
      try {
        await job.save();
      } catch (error) {
        if (error instanceof mongoose.Error.DocumentNotFoundError) throw new DisputeError('This job was updated by someone else. Please refresh.');
        throw error;
      }
    }

    const dispute = await openDispute({ job, user: req.user, role, category, requestedOutcome, description });
    const full = await populateDispute(Dispute.findById(dispute._id));
    res.status(201).json({ success: true, message: 'Problem reported. The other party and Agelgay support can now see it.', dispute: viewFor(full, role) });
  } catch (error) {
    return handle(res, error, 'Failed to report the problem', 'createDispute');
  }
};

/** GET /disputes/mine — disputes where I am the customer or the provider. */
export const getMyDisputes = async (req, res) => {
  try {
    const disputes = await populateDispute(
      Dispute.find({ $or: [{ customer: req.user._id }, { provider: req.user._id }] }).sort({ createdAt: -1 }).limit(100)
    );
    res.json({ success: true, disputes: disputes.map((d) => viewFor(d, roleInDispute(req.user, d))) });
  } catch (error) {
    return serverError(res, error, 'Failed to load problem reports', 'getMyDisputes');
  }
};

/** GET /disputes/job/:jobId — the latest dispute for a job (participants and dispute admins). */
export const getDisputeForJob = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.jobId)) return notFound(res, 'Job not found');
    const dispute = await populateDispute(Dispute.findOne({ job: req.params.jobId }).sort({ createdAt: -1 }));
    if (!dispute) {
      // Do not reveal whether a job exists to non-participants.
      const job = await Job.findById(req.params.jobId).select('customerId handymanId');
      if (!job) return notFound(res, 'Job not found');
      const providerUserId = await providerUserIdFor(job);
      const me = String(req.user._id);
      const allowed =
        String(job.customerId) === me || String(providerUserId) === me || hasPermission(req.user, PERMISSIONS.DISPUTES_READ);
      if (!allowed) return notFound(res, 'Job not found');
      return res.json({ success: true, dispute: null });
    }
    const role = roleInDispute(req.user, dispute);
    if (!role) return notFound(res, 'Job not found');
    res.json({ success: true, dispute: viewFor(dispute, role) });
  } catch (error) {
    return serverError(res, error, 'Failed to load the problem report', 'getDisputeForJob');
  }
};

/** GET /disputes/:id */
export const getDispute = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, 'Problem report not found');
    const dispute = await populateDispute(Dispute.findById(req.params.id));
    const role = dispute && roleInDispute(req.user, dispute);
    if (!role) return notFound(res, 'Problem report not found');
    res.json({ success: true, dispute: viewFor(dispute, role) });
  } catch (error) {
    return serverError(res, error, 'Failed to load the problem report', 'getDispute');
  }
};

/** POST /disputes/:id/comments { text, internal? } — participants and dispute managers. */
export const addComment = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, 'Problem report not found');
    const text = readText(req.body.text, { min: 2 });
    if (!text) return badRequest(res, 'Please write a message (2–2000 characters)');
    const dispute = await Dispute.findById(req.params.id);
    const role = dispute && roleInDispute(req.user, dispute);
    if (!role) return notFound(res, 'Problem report not found');
    if (role === 'admin' && !hasPermission(req.user, PERMISSIONS.DISPUTES_MANAGE)) {
      return res.status(403).json({ success: false, message: 'You can view but not reply to problem reports' });
    }
    if (!dispute.active) throw new DisputeError('This problem report is closed.');

    const internal = role === 'admin' && req.body.internal === true;
    dispute.timeline.push({ kind: 'comment', by: req.user._id, role, text, internal });
    if (role !== 'admin' && role !== dispute.openedByRole && !dispute.otherPartyRespondedAt) {
      dispute.otherPartyRespondedAt = new Date();
    }
    await dispute.save();

    if (!internal) {
      const name = req.user.fullName || (role === 'admin' ? 'Agelgay support' : role === 'customer' ? 'The customer' : 'The professional');
      const recipients = [dispute.customer, dispute.provider].filter((id) => String(id) !== String(req.user._id));
      await Promise.all(
        recipients.map((r) => notifyDispute(r, 'New reply on a problem report', `${role === 'admin' ? 'Agelgay support' : name}: ${text.slice(0, 140)}`, dispute))
      );
    }
    const full = await populateDispute(Dispute.findById(dispute._id));
    res.status(201).json({ success: true, dispute: viewFor(full, role) });
  } catch (error) {
    return handle(res, error, 'Failed to send the reply', 'addComment');
  }
};

/** POST /disputes/:id/withdraw { reason? } — the person who opened it closes it. */
export const withdrawDispute = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, 'Problem report not found');
    const dispute = await Dispute.findById(req.params.id);
    const role = dispute && roleInDispute(req.user, dispute);
    if (!role) return notFound(res, 'Problem report not found');
    if (String(dispute.openedBy) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Only the person who reported the problem can withdraw it' });
    }
    if (!dispute.active) throw new DisputeError('This problem report is already closed.');
    const reason = readText(req.body.reason, { min: 0, max: 500 }) || '';
    dispute.status = 'withdrawn';
    dispute.active = false;
    dispute.timeline.push({ kind: 'withdrawn', by: req.user._id, role, text: reason || undefined });
    await dispute.save();
    const other = role === 'customer' ? dispute.provider : dispute.customer;
    await notifyDispute(other, 'Problem report withdrawn', 'The problem report on your booking was withdrawn.', dispute);
    const full = await populateDispute(Dispute.findById(dispute._id));
    res.json({ success: true, dispute: viewFor(full, role) });
  } catch (error) {
    return handle(res, error, 'Failed to withdraw the problem report', 'withdrawDispute');
  }
};

// ------------------------------------------------------------------ admin

/** GET /admin/disputes?status=&assigned=me|unassigned&page=&limit= */
export const adminListDisputes = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const query = {};
    if (req.query.status === 'active') query.active = true;
    else if (['open', 'under_review', 'resolved', 'withdrawn'].includes(req.query.status)) query.status = req.query.status;
    if (req.query.assigned === 'me') query.assignedTo = req.user._id;
    if (req.query.assigned === 'unassigned') query.assignedTo = { $exists: false };
    const [disputes, total] = await Promise.all([
      populateDispute(Dispute.find(query).sort({ active: -1, createdAt: -1 }).skip(skip).limit(limit)),
      Dispute.countDocuments(query),
    ]);
    res.json({ success: true, disputes, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    return serverError(res, error, 'Failed to load problem reports', 'adminListDisputes');
  }
};

/** PUT /admin/disputes/:id/assign { assigneeId? } — defaults to the caller. */
export const adminAssignDispute = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, 'Problem report not found');
    const assigneeId = req.body.assigneeId || String(req.user._id);
    if (!isValidObjectId(assigneeId)) return badRequest(res, 'Invalid assignee');
    const assignee = assigneeId === String(req.user._id) ? req.user : await User.findById(assigneeId);
    if (!assignee || assignee.role !== 'admin' || !hasPermission(assignee, PERMISSIONS.DISPUTES_MANAGE)) {
      return badRequest(res, 'The assignee must be an admin who can handle problem reports');
    }
    const dispute = await Dispute.findById(req.params.id);
    if (!dispute) return notFound(res, 'Problem report not found');
    if (!dispute.active) throw new DisputeError('This problem report is closed.');
    const before = { status: dispute.status, assignedTo: dispute.assignedTo };
    dispute.assignedTo = assignee._id;
    dispute.assignedAt = new Date();
    dispute.status = 'under_review';
    dispute.timeline.push({ kind: 'assigned', by: req.user._id, role: 'admin', text: `Assigned to ${assignee.fullName || 'an admin'}`, internal: true });
    await dispute.save();
    await recordAudit(req, {
      action: 'dispute.assigned',
      targetType: 'Dispute',
      targetId: dispute._id,
      before,
      after: { status: dispute.status, assignedTo: assignee._id },
    });
    const full = await populateDispute(Dispute.findById(dispute._id));
    res.json({ success: true, dispute: full });
  } catch (error) {
    return handle(res, error, 'Failed to assign the problem report', 'adminAssignDispute');
  }
};

/** PUT /admin/disputes/:id/resolve { outcome, note } — note is shown to both parties. */
export const adminResolveDispute = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, 'Problem report not found');
    const outcome = DISPUTE_RESOLUTIONS.includes(req.body.outcome) ? req.body.outcome : null;
    if (!outcome) return badRequest(res, 'Please choose an outcome');
    const note = readText(req.body.note, { min: 10 });
    if (!note) return badRequest(res, 'Please explain the decision to both parties (at least 10 characters)');
    const dispute = await Dispute.findById(req.params.id);
    if (!dispute) return notFound(res, 'Problem report not found');
    if (!dispute.active) throw new DisputeError('This problem report is already closed.');
    const before = { status: dispute.status };
    dispute.status = 'resolved';
    dispute.active = false;
    dispute.resolution = { outcome, note, by: req.user._id, at: new Date() };
    if (!dispute.assignedTo) {
      dispute.assignedTo = req.user._id;
      dispute.assignedAt = new Date();
    }
    dispute.timeline.push({ kind: 'resolved', by: req.user._id, role: 'admin', text: note });
    await dispute.save();
    await recordAudit(req, {
      action: 'dispute.resolved',
      targetType: 'Dispute',
      targetId: dispute._id,
      reason: note,
      before,
      after: { status: 'resolved', outcome },
    });
    await Promise.all(
      [dispute.customer, dispute.provider].map((r) =>
        notifyDispute(r, 'Problem report resolved', `Agelgay support closed the problem report: ${note.slice(0, 160)}`, dispute)
      )
    );
    const full = await populateDispute(Dispute.findById(dispute._id));
    res.json({ success: true, dispute: full });
  } catch (error) {
    return handle(res, error, 'Failed to resolve the problem report', 'adminResolveDispute');
  }
};
