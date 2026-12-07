/**
 * Booking (Job) state machine — the single source of truth for which status
 * changes are allowed and by whom. Controllers must not assign job.status
 * directly; they call `assertTransition` / `applyTransition`.
 *
 * Legacy status names are kept so existing web and mobile clients continue to
 * work. Mapping to the target booking lifecycle (docs/AGELGAY_ARCHITECTURE.md):
 *
 *   requested   -> REQUESTED
 *   accepted    -> CONFIRMED / PROVIDER_ASSIGNED
 *   on_the_way  -> PROVIDER_EN_ROUTE
 *   in_progress -> IN_PROGRESS
 *   completed   -> AWAITING_CUSTOMER_INSPECTION (until customerConfirmedAt is set) / COMPLETED
 *   cancelled   -> CANCELLED
 *   rejected    -> (new) provider declined the request
 */

export const JOB_STATUSES = ['requested', 'accepted', 'on_the_way', 'in_progress', 'completed', 'cancelled', 'rejected'];
export const ACTIVE_STATUSES = ['requested', 'accepted', 'on_the_way', 'in_progress'];
export const TERMINAL_STATUSES = ['completed', 'cancelled', 'rejected'];

// from -> to -> actor roles allowed
const TRANSITIONS = {
  requested: {
    accepted: ['provider'],
    rejected: ['provider'],
    cancelled: ['customer', 'admin'],
  },
  accepted: {
    on_the_way: ['provider'],
    in_progress: ['provider'],
    cancelled: ['customer', 'provider', 'admin'],
  },
  on_the_way: {
    in_progress: ['provider'],
    cancelled: ['provider', 'admin'],
  },
  in_progress: {
    completed: ['provider'],
    cancelled: ['admin'],
  },
  completed: {},
  cancelled: {},
  rejected: {},
};

export class TransitionError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = 'TransitionError';
    this.status = status;
  }
}

export const canTransition = (from, to, actor) => Boolean(TRANSITIONS[from]?.[to]?.includes(actor));

export const allowedNextStatuses = (from, actor) =>
  Object.entries(TRANSITIONS[from] || {})
    .filter(([, actors]) => actors.includes(actor))
    .map(([to]) => to);

export const assertTransition = (from, to, actor) => {
  if (!JOB_STATUSES.includes(to)) throw new TransitionError(`Unknown status "${to}"`, 400);
  if (!canTransition(from, to, actor)) {
    throw new TransitionError(`A ${actor} cannot change a job from "${from}" to "${to}"`);
  }
};

/**
 * Validate and apply a transition to a mongoose Job document (not saved).
 * Records the change in statusHistory and sets lifecycle timestamps.
 */
export const applyTransition = (job, to, { actor, userId, note } = {}) => {
  const from = job.status;
  assertTransition(from, to, actor);
  const now = new Date();
  job.status = to;
  job.statusHistory = job.statusHistory || [];
  job.statusHistory.push({ from, to, at: now, by: userId, actor, note: note ? String(note).slice(0, 500) : undefined });
  if (to === 'completed') job.completedAt = now;
  if (to === 'cancelled') job.cancelledAt = now;
  if (to === 'rejected') job.rejectedAt = now;
  return { from, to };
};
