import mongoose from 'mongoose';

export const CONTACT_STATUSES = ['new', 'in_progress', 'resolved'];
export const CONTACT_TOPICS = ['general', 'booking', 'provider', 'account', 'other'];

/**
 * A message sent through the public contact form. Read and handled by
 * support staff in the admin panel. No IP address or device data is stored.
 */
const contactMessageSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
    phone: { type: String, trim: true, maxlength: 30 },
    topic: { type: String, enum: CONTACT_TOPICS, default: 'general' },
    message: { type: String, required: true, trim: true, minlength: 10, maxlength: 3000 },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    status: { type: String, enum: CONTACT_STATUSES, default: 'new', index: true },
    staffNote: { type: String, trim: true, maxlength: 1000 },
    handledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    handledAt: Date,
  },
  { timestamps: true }
);

contactMessageSchema.index({ createdAt: -1 });

export default mongoose.models.ContactMessage || mongoose.model('ContactMessage', contactMessageSchema);
