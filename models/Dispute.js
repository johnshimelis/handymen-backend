import crypto from 'crypto';
import mongoose from 'mongoose';

/**
 * A complaint about a job, raised by its customer or its provider, and the
 * record of how Agelgay support handled it.
 *
 * Agelgay does not hold customer money (customers pay providers directly), so
 * outcomes describe what was agreed or found — never a refund paid by Agelgay.
 */
export const DISPUTE_CATEGORIES = ['quality', 'incomplete', 'no_show', 'damage', 'pricing', 'conduct', 'other'];
export const DISPUTE_OUTCOMES_REQUESTED = ['rework', 'explanation', 'price_adjustment', 'other'];
export const DISPUTE_STATUSES = ['open', 'under_review', 'resolved', 'withdrawn'];
export const ACTIVE_DISPUTE_STATUSES = ['open', 'under_review'];
export const DISPUTE_RESOLUTIONS = [
  'rework_agreed',
  'resolved_between_parties',
  'provider_at_fault',
  'customer_at_fault',
  'no_fault_found',
  'insufficient_evidence',
  'other',
];

const timelineEntrySchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['opened', 'comment', 'assigned', 'resolved', 'withdrawn'], required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['customer', 'provider', 'admin'], required: true },
    text: { type: String, trim: true, maxlength: 2000 },
    // Internal notes are only visible to admins.
    internal: { type: Boolean, default: false },
    at: { type: Date, default: Date.now },
  },
  { _id: true }
);

const disputeSchema = new mongoose.Schema(
  {
    reference: {
      type: String,
      unique: true,
      default: () => `DSP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    },
    job: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true, index: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    openedByRole: { type: String, enum: ['customer', 'provider'], required: true },
    category: { type: String, enum: DISPUTE_CATEGORIES, required: true },
    requestedOutcome: { type: String, enum: DISPUTE_OUTCOMES_REQUESTED, default: 'other' },
    description: { type: String, required: true, trim: true, minlength: 10, maxlength: 2000 },
    status: { type: String, enum: DISPUTE_STATUSES, default: 'open', index: true },
    // true while open or under review; a partial unique index allows one active dispute per job.
    active: { type: Boolean, default: true },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    assignedAt: Date,
    otherPartyRespondedAt: Date,
    timeline: { type: [timelineEntrySchema], default: [] },
    resolution: {
      outcome: { type: String, enum: DISPUTE_RESOLUTIONS },
      note: { type: String, trim: true, maxlength: 2000 },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      at: Date,
    },
  },
  { timestamps: true }
);

disputeSchema.index({ job: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_dispute_per_job' });
disputeSchema.index({ status: 1, createdAt: -1 });
disputeSchema.index({ assignedTo: 1, status: 1 });

export default mongoose.model('Dispute', disputeSchema);
