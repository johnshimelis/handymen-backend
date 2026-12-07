import AuditLog from '../models/AuditLog.js';
import { effectiveAdminRole } from '../config/permissions.js';

/**
 * Record a sensitive action. Callers await this so a failed audit write fails
 * the request rather than silently dropping the trail.
 */
export const recordAudit = async (req, { action, targetType, targetId, reason, before, after }) => {
  return AuditLog.create({
    actor: req.user._id,
    actorRole: effectiveAdminRole(req.user) || req.user.role,
    action,
    targetType,
    targetId,
    reason,
    before,
    after,
    ip: req.ip,
  });
};
