import mongoose from 'mongoose';
import Job from '../models/Job.js';
import Handyman from '../models/Handyman.js';
import Payment from '../models/Payment.js';
import Notification from '../models/Notification.js';
import { getConfig } from '../config/env.js';
import { parseAmount, splitCommission } from '../utils/money.js';
import { serverError, badRequest, notFound, forbidden, isValidObjectId } from '../utils/http.js';
import { openDispute, confirmationBlocked, DisputeError } from '../services/disputes.js';
import {
  applyTransition,
  allowedNextStatuses,
  TransitionError,
  JOB_STATUSES,
} from '../services/jobStateMachine.js';

const notify = (recipient, title, message, job) =>
  Notification.create({
    recipient,
    type: 'job_update',
    title,
    message,
    data: { jobId: job._id, jobCategory: job.description || job.category },
  });

const isValidCoordinates = (coords) =>
  Array.isArray(coords) &&
  coords.length === 2 &&
  coords.every((c) => typeof c === 'number' || (typeof c === 'string' && c.trim() !== '')) &&
  Math.abs(Number(coords[0])) <= 180 &&
  Math.abs(Number(coords[1])) <= 90 &&
  coords.every((c) => Number.isFinite(Number(c)));

/**
 * Persist a job whose status was changed by applyTransition, but only if no
 * other request changed it first (optimistic concurrency on the previous status).
 */
const saveTransition = async (job, from) => {
  job.$where = { status: from };
  try {
    await job.save();
  } catch (error) {
    if (error instanceof mongoose.Error.DocumentNotFoundError || error instanceof mongoose.Error.VersionError) {
      throw new TransitionError('This job was updated by someone else. Please refresh and try again.');
    }
    throw error;
  }
};

const handleError = (res, error, message, context) => {
  if (error instanceof TransitionError) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  return serverError(res, error, message, context);
};

const statusFilter = (status) => (typeof status === 'string' && JOB_STATUSES.includes(status) ? status : undefined);

/**
 * POST /jobs — customer requests a job from a provider.
 */
export const createJob = async (req, res) => {
  try {
    const { handymanId, category, description, location, preferredTime, price } = req.body;

    if (!handymanId || !category || !description || !location) {
      return badRequest(res, 'Please provide all required fields');
    }
    if (typeof handymanId !== 'string' || !isValidObjectId(handymanId)) {
      return badRequest(res, 'Invalid provider id');
    }
    if (typeof category !== 'string' || category.trim().length === 0 || category.length > 100) {
      return badRequest(res, 'Invalid service category');
    }
    if (typeof description !== 'string' || description.trim().length === 0 || description.length > 5000) {
      return badRequest(res, 'Description is required (max 5000 characters)');
    }

    const amount = parseAmount(price, { min: 0.01 });
    if (amount === null) {
      return badRequest(res, 'Price must be a positive ETB amount with at most 2 decimal places');
    }

    if (!location || !isValidCoordinates(location.coordinates)) {
      return badRequest(res, 'Valid location coordinates are required');
    }

    // Some clients send Handyman._id, others the provider's User._id; support both.
    const handyman = (await Handyman.findById(handymanId)) || (await Handyman.findOne({ userId: handymanId }));

    if (!handyman || !handyman.isActive) {
      return notFound(res, 'Handyman not found or inactive');
    }

    if (String(handyman.userId) === String(req.user._id)) {
      return badRequest(res, 'You cannot book your own service');
    }

    let preferred;
    if (preferredTime) {
      preferred = new Date(preferredTime);
      if (Number.isNaN(preferred.getTime())) return badRequest(res, 'Invalid preferred time');
    }

    const { commission } = splitCommission(amount, getConfig().commissionRatePercent);

    const job = new Job({
      customerId: req.user._id,
      handymanId: handyman._id,
      category: category.trim(),
      description: description.trim(),
      location: {
        coordinates: [Number(location.coordinates[0]), Number(location.coordinates[1])],
        address: typeof location.address === 'string' ? location.address.slice(0, 500) : '',
        areaName: typeof location.areaName === 'string' ? location.areaName.slice(0, 200) : '',
      },
      price: amount,
      commission,
      preferredTime: preferred,
      status: 'requested',
      statusHistory: [{ from: null, to: 'requested', at: new Date(), by: req.user._id, actor: 'customer' }],
    });

    await job.save();

    await job.populate({ path: 'handymanId', select: 'userId skillCategories basePrice rating', populate: { path: 'userId', select: 'fullName profilePhoto' } });

    await notify(
      handyman.userId,
      'New Job Request! 📬',
      `${req.user.fullName || 'A customer'} is requesting your ${job.description || category} services`,
      job
    );

    res.status(201).json({ success: true, message: 'Job request created successfully', job });
  } catch (error) {
    return serverError(res, error, 'Failed to create job request', 'createJob');
  }
};

/**
 * GET /jobs/customer/my-jobs
 */
export const getCustomerJobs = async (req, res) => {
  try {
    const query = { customerId: req.user._id };
    const status = statusFilter(req.query.status);
    if (status) query.status = status;

    const jobs = await Job.find(query)
      .populate({
        path: 'handymanId',
        select: 'userId skillCategories basePrice rating',
        populate: { path: 'userId', select: 'fullName profilePhoto phoneNumber' },
      })
      // Order by last activity (message) so chat lists stay fresh.
      .sort({ lastMessageAt: -1, updatedAt: -1, createdAt: -1 })
      .limit(200);

    res.status(200).json({ success: true, count: jobs.length, jobs });
  } catch (error) {
    return serverError(res, error, 'Failed to get jobs', 'getCustomerJobs');
  }
};

/**
 * GET /jobs/handyman/my-jobs
 */
export const getHandymanJobs = async (req, res) => {
  try {
    const handyman = await Handyman.findOne({ userId: req.user._id });
    if (!handyman) return notFound(res, 'Handyman profile not found');

    const query = { handymanId: handyman._id };
    const status = statusFilter(req.query.status);
    if (status) query.status = status;

    const jobs = await Job.find(query)
      .populate('customerId', 'fullName phoneNumber profilePhoto')
      .sort({ lastMessageAt: -1, updatedAt: -1, createdAt: -1 })
      .limit(200);

    res.status(200).json({ success: true, count: jobs.length, jobs });
  } catch (error) {
    return serverError(res, error, 'Failed to get jobs', 'getHandymanJobs');
  }
};

/** Load a job assigned to the calling provider, or respond 404. */
const loadProviderJob = async (req, res) => {
  if (!isValidObjectId(req.params.jobId)) {
    notFound(res, 'Job not found');
    return {};
  }
  const handyman = await Handyman.findOne({ userId: req.user._id });
  if (!handyman) {
    notFound(res, 'Handyman profile not found');
    return {};
  }
  const job = await Job.findOne({ _id: req.params.jobId, handymanId: handyman._id });
  if (!job) {
    notFound(res, 'Job not found');
    return {};
  }
  return { handyman, job };
};

/**
 * PUT /jobs/:jobId/accept
 */
export const acceptJob = async (req, res) => {
  try {
    const { handyman, job } = await loadProviderJob(req, res);
    if (!job) return;

    if (job.status !== 'requested') {
      return res.status(409).json({ success: false, message: 'Job not found or already processed' });
    }

    const { from } = applyTransition(job, 'accepted', { actor: 'provider', userId: req.user._id });
    if (req.body.scheduledTime) {
      const scheduled = new Date(req.body.scheduledTime);
      if (Number.isNaN(scheduled.getTime())) return badRequest(res, 'Invalid scheduled time');
      job.scheduledTime = scheduled;
    }
    await saveTransition(job, from);

    await Handyman.updateOne({ _id: handyman._id }, { $inc: { totalJobs: 1 } });

    await notify(
      job.customerId,
      'Job Accepted! ✅',
      `${req.user.fullName || 'A handyman'} has accepted your ${job.description || job.category} request`,
      job
    );

    await job.populate('customerId', 'fullName phoneNumber');
    res.status(200).json({ success: true, message: 'Job accepted successfully', job });
  } catch (error) {
    return handleError(res, error, 'Failed to accept job', 'acceptJob');
  }
};

/**
 * PUT /jobs/:jobId/reject — provider declines a request.
 * Previously this only set cancelledAt and left the job "requested"; it now
 * moves the job to the terminal "rejected" status.
 */
export const rejectJob = async (req, res) => {
  try {
    const { job } = await loadProviderJob(req, res);
    if (!job) return;

    if (job.status !== 'requested') {
      return res.status(409).json({ success: false, message: 'Job not found or already processed' });
    }

    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    const { from } = applyTransition(job, 'rejected', { actor: 'provider', userId: req.user._id, note: reason });
    job.rejectionReason = reason || undefined;
    await saveTransition(job, from);

    await notify(
      job.customerId,
      'Job Request Declined ❌',
      `${req.user.fullName || 'The handyman'} has declined your ${job.description || job.category} request. Reason: ${reason || 'Not specified'}`,
      job
    );

    res.status(200).json({ success: true, message: 'Job rejected successfully', job });
  } catch (error) {
    return handleError(res, error, 'Failed to reject job', 'rejectJob');
  }
};

const STATUS_COPY = {
  on_the_way: ['Handyman on the way! 🚚', 'is on the way'],
  in_progress: ['Service Started! 🛠️', 'has started working'],
  completed: ['Job Completed! ✨', 'has completed the job'],
  cancelled: ['Job Cancelled ⛔', 'has cancelled the job'],
};

/**
 * Create the internal payment record for a completed job exactly once.
 * This is a ledger entry for cash/manual settlement — not proof that money moved.
 */
const ensurePaymentRecord = async (job) => {
  const { amount, commission, providerEarning } = splitCommission(job.price, getConfig().commissionRatePercent);
  return Payment.findOneAndUpdate(
    { jobId: job._id },
    {
      $setOnInsert: {
        jobId: job._id,
        customerId: job.customerId,
        handymanId: job.handymanId,
        amount,
        commission,
        handymanEarning: providerEarning,
        status: 'pending',
        paymentMethod: job.paymentMethod || 'cash',
        currency: 'ETB',
        source: 'job_completion',
      },
    },
    { upsert: true, new: true }
  );
};

/**
 * PUT /jobs/:jobId/status — provider progresses an accepted job.
 */
export const updateJobStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['on_the_way', 'in_progress', 'completed', 'cancelled'].includes(status)) {
      return badRequest(res, 'Invalid status');
    }

    const { handyman, job } = await loadProviderJob(req, res);
    if (!job) return;

    const note = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 500) : undefined;
    const { from } = applyTransition(job, status, { actor: 'provider', userId: req.user._id, note });
    if (status === 'cancelled') {
      job.cancelledBy = 'handyman';
      job.cancellationReason = note || 'Cancelled by provider';
    }
    await saveTransition(job, from);

    if (status === 'completed') {
      // The state machine guarantees a job can only be completed once.
      await Handyman.updateOne({ _id: handyman._id }, { $inc: { completedJobs: 1 } });
      await ensurePaymentRecord(job);
    }

    const [title, phrase] = STATUS_COPY[status];
    await notify(
      job.customerId,
      title,
      `${req.user.fullName || 'The handyman'} ${phrase} for your ${job.description || job.category} request`,
      job
    );

    res.status(200).json({ success: true, message: 'Job status updated successfully', job });
  } catch (error) {
    return handleError(res, error, 'Failed to update job status', 'updateJobStatus');
  }
};

/**
 * GET /jobs/:jobId — visible to the job's customer, its provider, and admins.
 */
export const getJobById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.jobId)) return notFound(res, 'Job not found');

    const job = await Job.findById(req.params.jobId)
      .populate('customerId', 'fullName phoneNumber profilePhoto')
      .populate({ path: 'handymanId', populate: { path: 'userId', select: 'fullName profilePhoto phoneNumber' } })
      .populate('rating');

    if (!job) return notFound(res, 'Job not found');

    const isCustomer = String(job.customerId?._id) === String(req.user._id);
    const isProvider = String(job.handymanId?.userId?._id) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';

    if (!isCustomer && !isProvider && !isAdmin) return forbidden(res);

    const actor = isProvider ? 'provider' : isCustomer ? 'customer' : 'admin';
    res.status(200).json({
      success: true,
      job,
      allowedNextStatuses: allowedNextStatuses(job.status, actor),
      canConfirmCompletion:
        isCustomer && job.status === 'completed' && !job.customerConfirmedAt && !(await confirmationBlocked(job)),
    });
  } catch (error) {
    return serverError(res, error, 'Failed to get job', 'getJobById');
  }
};

/**
 * PUT /jobs/:jobId/cancel — customer cancels a request that has not started.
 */
export const cancelJob = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.jobId)) return notFound(res, 'Job not found or cannot be cancelled');

    const job = await Job.findOne({ _id: req.params.jobId, customerId: req.user._id });
    if (!job || !['requested', 'accepted'].includes(job.status)) {
      return notFound(res, 'Job not found or cannot be cancelled');
    }

    const reason = typeof req.body.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim().slice(0, 500) : 'Customer cancelled';
    const { from } = applyTransition(job, 'cancelled', { actor: 'customer', userId: req.user._id, note: reason });
    job.cancelledBy = 'customer';
    job.cancellationReason = reason;
    await saveTransition(job, from);

    const handyman = await Handyman.findById(job.handymanId);
    if (handyman) {
      await notify(
        handyman.userId,
        'Job Cancelled by Customer ⚠️',
        `${req.user.fullName || 'The customer'} has cancelled the ${job.description || job.category} request. Reason: ${reason}`,
        job
      );
    }

    res.status(200).json({ success: true, message: 'Job cancelled successfully', job });
  } catch (error) {
    return handleError(res, error, 'Failed to cancel job', 'cancelJob');
  }
};

/** Load a completed job owned by the calling customer that has not been inspected yet. */
const loadInspectableJob = async (req, res) => {
  if (!isValidObjectId(req.params.jobId)) {
    notFound(res, 'Job not found');
    return null;
  }
  const job = await Job.findOne({ _id: req.params.jobId, customerId: req.user._id });
  if (!job) {
    notFound(res, 'Job not found');
    return null;
  }
  if (job.status !== 'completed') {
    res.status(409).json({ success: false, message: 'Only completed jobs can be inspected' });
    return null;
  }
  if (job.customerConfirmedAt) {
    res.status(409).json({ success: false, message: 'This job has already been inspected' });
    return null;
  }
  if (await confirmationBlocked(job)) {
    res.status(409).json({ success: false, message: 'There is an open problem report on this job. Withdraw it or wait for it to be resolved first.' });
    return null;
  }
  return job;
};

/**
 * PUT /jobs/:jobId/confirm-completion — customer accepts the completed work.
 */
export const confirmCompletion = async (req, res) => {
  try {
    const job = await loadInspectableJob(req, res);
    if (!job) return;

    job.customerConfirmedAt = new Date();
    job.statusHistory.push({ from: 'completed', to: 'completed', at: job.customerConfirmedAt, by: req.user._id, actor: 'customer', note: 'Customer confirmed completion' });
    job.$where = { customerConfirmedAt: { $exists: false } };
    await job.save();

    const handyman = await Handyman.findById(job.handymanId);
    if (handyman) {
      await notify(handyman.userId, 'Work approved ✅', `${req.user.fullName || 'The customer'} confirmed the ${job.category} job is complete.`, job);
    }

    res.status(200).json({ success: true, message: 'Completion confirmed', job });
  } catch (error) {
    if (error instanceof mongoose.Error.DocumentNotFoundError || error instanceof mongoose.Error.VersionError) {
      return res.status(409).json({ success: false, message: 'This job has already been inspected' });
    }
    return serverError(res, error, 'Failed to confirm completion', 'confirmCompletion');
  }
};

/**
 * PUT /jobs/:jobId/report-issue — customer reports a problem with completed work.
 * Recorded on the job and opens a dispute (provider reply, admin review, outcome).
 */
export const reportIssue = async (req, res) => {
  try {
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
    if (description.length < 10 || description.length > 2000) {
      return badRequest(res, 'Please describe the problem (10–2000 characters)');
    }

    const job = await loadInspectableJob(req, res);
    if (!job) return;

    job.customerIssueReport = { reportedAt: new Date(), description };
    job.statusHistory.push({ from: 'completed', to: 'completed', at: new Date(), by: req.user._id, actor: 'customer', note: 'Customer reported an issue' });
    job.$where = { customerConfirmedAt: { $exists: false } };
    await job.save();

    // Open a dispute so the report has a workflow (provider reply, admin review, outcome).
    // openDispute notifies the provider.
    const dispute = await openDispute({ job, user: req.user, role: 'customer', category: 'quality', requestedOutcome: 'other', description });

    res.status(200).json({ success: true, message: 'Issue reported. The provider has been notified and the report is visible to Agelgay support.', job, disputeId: dispute._id });
  } catch (error) {
    if (error instanceof mongoose.Error.DocumentNotFoundError || error instanceof mongoose.Error.VersionError) {
      return res.status(409).json({ success: false, message: 'This job has already been inspected' });
    }
    if (error instanceof DisputeError) return res.status(error.status).json({ success: false, message: error.message });
    return serverError(res, error, 'Failed to report issue', 'reportIssue');
  }
};
