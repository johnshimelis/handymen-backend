/**
 * Administrative RBAC.
 *
 * `User.role === 'admin'` grants access to the admin API; `User.adminRole`
 * narrows what that admin may do. Admin accounts created before adminRole
 * existed have no adminRole and are treated as SUPER_ADMIN so existing
 * operators keep working; assign explicit roles with scripts/create-admin.js.
 */

export const PERMISSIONS = Object.freeze({
  DASHBOARD_READ: 'dashboard.read',
  USERS_READ: 'users.read',
  USERS_SUSPEND: 'users.suspend',
  USERS_MANAGE_ROLES: 'users.manage_roles',
  PROVIDERS_READ: 'providers.read',
  PROVIDERS_VERIFY: 'providers.verify',
  JOBS_READ: 'jobs.read',
  JOBS_MANAGE: 'jobs.manage',
  PAYMENTS_READ: 'payments.read',
  AUDIT_READ: 'audit.read',
  REPORTS_READ: 'reports.read',
  SUPPORT_INBOX: 'support.inbox',
  DISPUTES_READ: 'disputes.read',
  DISPUTES_MANAGE: 'disputes.manage',
});

const P = PERMISSIONS;
const ALL = Object.values(P);

export const ADMIN_ROLES = Object.freeze({
  SUPER_ADMIN: ALL,
  OPERATIONS_ADMIN: [P.DASHBOARD_READ, P.USERS_READ, P.USERS_SUSPEND, P.PROVIDERS_READ, P.JOBS_READ, P.JOBS_MANAGE, P.AUDIT_READ, P.REPORTS_READ, P.SUPPORT_INBOX, P.DISPUTES_READ, P.DISPUTES_MANAGE],
  PROVIDER_VERIFICATION_ADMIN: [P.DASHBOARD_READ, P.USERS_READ, P.PROVIDERS_READ, P.PROVIDERS_VERIFY],
  CUSTOMER_SUPPORT: [P.DASHBOARD_READ, P.USERS_READ, P.PROVIDERS_READ, P.JOBS_READ, P.SUPPORT_INBOX, P.DISPUTES_READ, P.DISPUTES_MANAGE],
  FINANCE_ADMIN: [P.DASHBOARD_READ, P.JOBS_READ, P.PAYMENTS_READ, P.REPORTS_READ],
  CONTENT_ADMIN: [P.DASHBOARD_READ],
  ANALYST: [P.DASHBOARD_READ, P.REPORTS_READ],
});

export const ADMIN_ROLE_NAMES = Object.keys(ADMIN_ROLES);

export const effectiveAdminRole = (user) => {
  if (!user || user.role !== 'admin') return null;
  return user.adminRole && ADMIN_ROLES[user.adminRole] ? user.adminRole : 'SUPER_ADMIN';
};

export const permissionsFor = (user) => {
  const role = effectiveAdminRole(user);
  return role ? ADMIN_ROLES[role] : [];
};

export const hasPermission = (user, permission) => permissionsFor(user).includes(permission);
