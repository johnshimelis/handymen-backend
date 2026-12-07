import crypto from 'crypto';
import mongoose from 'mongoose';
import { JOB_STATUSES } from '../services/jobStateMachine.js';

/**
 * Job Schema
 * Represents a service request from customer to handyman
 */
const jobSchema = new mongoose.Schema(
  {
    jobId: {
      type: String,
      required: false, // Auto-generated in pre-save hook
      unique: true,
      sparse: true,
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
    category: {
      type: String,
      required: [true, 'Service category is required'],
    },
    description: {
      type: String,
      required: [true, 'Job description is required'],
      trim: true,
    },
    location: {
      coordinates: {
        type: [Number], // [longitude, latitude]
        required: true,
      },
      address: {
        type: String,
        required: [true, 'Address is required'],
        trim: true,
      },
      areaName: {
        type: String,
        trim: true,
      },
    },
    status: {
      type: String,
      enum: JOB_STATUSES,
      default: 'requested',
    },
    // Timestamped record of every status change (see services/jobStateMachine.js).
    statusHistory: [
      {
        _id: false,
        from: String,
        to: String,
        at: Date,
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        actor: { type: String, enum: ['customer', 'provider', 'admin', 'system'] },
        note: String,
      },
    ],
    price: {
      type: Number,
      required: [true, 'Price is required'],
      min: 0,
    },
    commission: {
      type: Number,
      default: 0,
    },
    preferredTime: {
      type: Date,
    },
    scheduledTime: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
    cancelledAt: {
      type: Date,
    },
    cancellationReason: {
      type: String,
    },
    cancelledBy: {
      type: String,
      enum: ['customer', 'handyman', 'admin'],
    },
    rejectedAt: {
      type: Date,
    },
    rejectionReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    // Customer inspection after the provider marks the job completed.
    customerConfirmedAt: {
      type: Date,
    },
    customerIssueReport: {
      reportedAt: Date,
      description: { type: String, trim: true, maxlength: 2000 },
    },
    rating: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Rating',
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'refunded'],
      default: 'pending',
    },
    paymentMethod: {
      type: String,
      enum: ['cash', 'mobile_money', 'bank_transfer'],
      default: 'cash',
    },

    // Chat metadata (used to order conversations in chat list)
    lastMessageText: {
      type: String,
      default: '',
      trim: true,
    },
    lastMessageAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for efficient queries
jobSchema.index({ customerId: 1, status: 1 });
jobSchema.index({ handymanId: 1, status: 1 });
jobSchema.index({ status: 1 });
jobSchema.index({ createdAt: -1 });
jobSchema.index({ 'location.coordinates': '2dsphere' });

// Generate unique job ID before saving
jobSchema.pre('save', async function (next) {
  if (!this.jobId) {
    const timestamp = Date.now().toString(36);
    const random = crypto.randomBytes(4).toString('hex').slice(0, 6);
    this.jobId = `JOB-${timestamp}-${random}`.toUpperCase();
  }
  next();
});

export default mongoose.model('Job', jobSchema);

