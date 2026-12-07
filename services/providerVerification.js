/**
 * Provider verification workflow.
 *
 *   NOT_SUBMITTED ──provider submits──▶ SUBMITTED ──admin──▶ UNDER_REVIEW
 *   UNDER_REVIEW ──admin──▶ APPROVED | REJECTED | ADDITIONAL_INFORMATION_REQUIRED
 *   ADDITIONAL_INFORMATION_REQUIRED | REJECTED ──provider resubmits──▶ SUBMITTED
 *   APPROVED ──admin──▶ SUSPENDED ──admin──▶ APPROVED (reinstate) | REJECTED
 *
 * Only an administrator decision can reach APPROVED. Uploading documents or
 * editing a profile never verifies a provider. `isVerified` mirrors APPROVED
 * for older clients.
 */

export const VERIFICATION_STATUSES = [
  'NOT_SUBMITTED',
  'SUBMITTED',
  'UNDER_REVIEW',
  'ADDITIONAL_INFORMATION_REQUIRED',
  'APPROVED',
  'REJECTED',
  'SUSPENDED',
];

const ADMIN_TRANSITIONS = {
  SUBMITTED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'ADDITIONAL_INFORMATION_REQUIRED'],
  UNDER_REVIEW: ['APPROVED', 'REJECTED', 'ADDITIONAL_INFORMATION_REQUIRED'],
  ADDITIONAL_INFORMATION_REQUIRED: ['UNDER_REVIEW', 'REJECTED'],
  APPROVED: ['SUSPENDED'],
  SUSPENDED: ['APPROVED', 'REJECTED'],
  REJECTED: ['UNDER_REVIEW'],
  NOT_SUBMITTED: [],
};

const PROVIDER_RESUBMIT_FROM = ['NOT_SUBMITTED', 'ADDITIONAL_INFORMATION_REQUIRED', 'REJECTED'];

// Decisions that must carry a written reason (shown to the provider / kept in the audit log).
export const REASON_REQUIRED = ['REJECTED', 'ADDITIONAL_INFORMATION_REQUIRED', 'SUSPENDED'];

/** Effective status, including documents created before verificationStatus existed. */
export const getVerificationStatus = (handyman) => {
  if (handyman.verificationStatus) return handyman.verificationStatus;
  return handyman.isVerified ? 'APPROVED' : 'SUBMITTED';
};

export const canAdminTransition = (from, to) => Boolean(ADMIN_TRANSITIONS[from]?.includes(to));

export const allowedAdminDecisions = (from) => ADMIN_TRANSITIONS[from] || [];

export const setVerificationStatus = (handyman, status, note) => {
  handyman.verificationStatus = status;
  handyman.isVerified = status === 'APPROVED';
  handyman.verificationUpdatedAt = new Date();
  if (note !== undefined) handyman.verificationNote = note;
};

/** Provider-side: (re)submit for review after registration or after being asked for more info. */
export const markSubmittedByProvider = (handyman) => {
  const current = getVerificationStatus(handyman);
  if (PROVIDER_RESUBMIT_FROM.includes(current)) {
    setVerificationStatus(handyman, 'SUBMITTED');
    return true;
  }
  return false;
};
