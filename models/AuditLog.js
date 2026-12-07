import mongoose from 'mongoose';

/**
 * Append-only audit trail for sensitive actions (admin decisions, account
 * suspensions, verification outcomes, role changes).
 *
 * Entries are never updated or deleted through the application: the model
 * blocks update/delete query helpers. Retention and archival are an
 * operational policy (see docs/AGELGAY_SECURITY_AUDIT.md).
 */
const auditLogSchema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    actorRole: { type: String, required: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
    reason: { type: String, trim: true, maxlength: 2000 },
    before: { type: mongoose.Schema.Types.Mixed },
    after: { type: mongoose.Schema.Types.Mixed },
    ip: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

const immutable = function (next) {
  next(new Error('Audit log entries are immutable'));
};
['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace'].forEach((op) => {
  auditLogSchema.pre(op, immutable);
});
auditLogSchema.pre('save', function (next) {
  if (!this.isNew) return next(new Error('Audit log entries are immutable'));
  next();
});

export default mongoose.model('AuditLog', auditLogSchema);
