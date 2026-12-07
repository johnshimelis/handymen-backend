import mongoose from 'mongoose';

/**
 * Payment Schema
 * Tracks payments and commissions
 */
const paymentSchema = new mongoose.Schema(
  {
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      required: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    handymanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Handyman',
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    commission: {
      type: Number,
      required: true,
      min: 0,
    },
    handymanEarning: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: ['pending', 'completed', 'refunded'],
      default: 'pending',
    },
    paymentMethod: {
      type: String,
      enum: ['cash', 'mobile_money', 'bank_transfer'],
      required: true,
    },
    transactionId: {
      type: String,
      trim: true,
    },
    paidAt: {
      type: Date,
    },
    currency: {
      type: String,
      default: 'ETB',
    },
    // How this record came to exist. Internal records are NOT proof of a money transfer.
    source: {
      type: String,
      enum: ['job_completion', 'manual', 'gateway'],
      default: 'job_completion',
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
// NOTE: jobId is intended to be unique (one payment record per job). The
// application enforces this with an idempotent upsert. A unique index is added
// by scripts/migrations/001-dedupe-payments.js after checking existing data,
// because building it on a collection that already contains duplicates fails.
paymentSchema.index({ jobId: 1 });
paymentSchema.index({ customerId: 1 });
paymentSchema.index({ handymanId: 1 });
paymentSchema.index({ status: 1 });

export default mongoose.model('Payment', paymentSchema);

