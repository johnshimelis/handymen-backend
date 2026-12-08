import Dispute from '../models/Dispute.js';
import Handyman from '../models/Handyman.js';
import Notification from '../models/Notification.js';
import { hasPermission, PERMISSIONS } from '../config/permissions.js';

export class DisputeError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

/** Statuses in which a job can have a complaint raised about it. */
export const DISPUTABLE_JOB_STATUSES = ['accepted', 'on_the_way', 'in_progress', 'completed', 'cancelled'];

export const disputeWindowDays = () => {
  const n = parseInt(process.env.DISPUTE_WINDOW_DAYS, 10);
  return Number.isFinite(n) && n > 0 ? n : 30;
};

/** The user id of the provider behind a job (jobs reference the Handyman profile). */
export const providerUserIdFor = async (job) => {
  const ref = job.handymanId;
  if (ref && typeof ref === 'object' && ref.userId) return ref.userId._id || ref.userId;
  const handyman = await Handyman.findById(ref).select('userId');
  return handyman?.userId;
};

/** 'customer' | 'provider' | 'admin' | null for this user and dispute. */
export const roleInDispute = (user, dispute) => {
  const id = String(user._id);
  if (String(dispute.customer?._id || dispute.customer) === id) return 'customer';
  if (String(dispute.provider?._id || dispute.provider) === id) return 'provider';
  if (user.role === 'admin' && hasPermission(user, PERMISSIONS.DISPUTES_READ)) return 'admin';
  return null;
};

/** Hide admin-only notes from customers and providers. */
export const viewFor = (dispute, role) => {
  const plain = typeof dispute.toObject === 'function' ? dispute.toObject() : { ...dispute };
  if (role !== 'admin') {
    plain.timeline = (plain.timeline || []).filter((e) => !e.internal);
    delete plain.assignedTo;
  }
  return plain;
};

export const notifyDispute = (recipient, title, message, dispute) =>
  Notification.create({
    recipient,
    type: 'job_update',
    title,
    message,
    data: { jobId: dispute.job?._id || dispute.job, disputeId: dispute._id },
  });

/**
 * Open a dispute for a job. The caller has already checked that `user` is the
 * job's customer or provider. Throws DisputeError for business-rule failures.
 */
export const openDispute = async ({ job, user, role, category, requestedOutcome, description }) => {
  if (!DISPUTABLE_JOB_STATUSES.includes(job.status)) {
    throw new DisputeError('You can raise a problem once the booking has been accepted.');
  }
  if (job.status === 'completed' && job.completedAt) {
    const ageDays = (Date.now() - new Date(job.completedAt).getTime()) / 86_400_000;
    if (ageDays > disputeWindowDays()) {
      throw new DisputeError(`Problems must be reported within ${disputeWindowDays()} days of completion. Please contact support.`);
    }
  }
  const providerUserId = await providerUserIdFor(job);
  if (!providerUserId) throw new DisputeError('This booking has no provider.', 409);

  try {
    const dispute = await Dispute.create({
      job: job._id,
      customer: job.customerId?._id || job.customerId,
      provider: providerUserId,
      openedBy: user._id,
      openedByRole: role,
      category,
      requestedOutcome: requestedOutcome || 'other',
      description,
      timeline: [{ kind: 'opened', by: user._id, role, text: description }],
    });
    const otherParty = role === 'customer' ? providerUserId : dispute.customer;
    await notifyDispute(
      otherParty,
      'A problem was reported',
      `${user.fullName || (role === 'customer' ? 'The customer' : 'The professional')} reported a problem with the ${job.category} booking. Please reply in the booking.`,
      dispute
    );
    return dispute;
  } catch (error) {
    if (error?.code === 11000) throw new DisputeError('There is already an open problem report for this booking.');
    throw error;
  }
};

/**
 * Whether the customer must wait before confirming completed work: there is an
 * active problem report, or an older issue report that never became a dispute.
 * Once a report is withdrawn or resolved the customer can confirm again.
 */
export const confirmationBlocked = async (job) => {
  if (await Dispute.exists({ job: job._id, active: true })) return true;
  if (job.customerIssueReport?.reportedAt && !(await Dispute.exists({ job: job._id }))) return true;
  return false;
};
