/**
 * Money helpers.
 *
 * Amounts are stored as Number (ETB with up to 2 decimals) for compatibility
 * with existing documents. All arithmetic is done in integer cents (santim)
 * so results are exact and never carry floating-point residue such as
 * 0.30000000000000004.
 */

export const CURRENCY = 'ETB';

export const toCents = (amount) => {
  const n = Number(amount);
  if (!Number.isFinite(n)) throw new TypeError(`Invalid money amount: ${amount}`);
  return Math.round(n * 100);
};

export const fromCents = (cents) => cents / 100;

/** Validate a client-supplied price: finite, non-negative, at most 2 decimals, bounded. */
export const parseAmount = (value, { min = 0, max = 100_000_000 } = {}) => {
  const n = typeof value === 'string' ? Number(value.trim()) : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return null;
  return Math.round(n * 100) / 100;
};

/**
 * Split a gross amount into platform commission and provider earning.
 * Commission is rounded half-up to the nearest cent; earning is the exact remainder,
 * so commission + earning always equals the gross amount.
 */
export const splitCommission = (amount, ratePercent) => {
  const grossCents = toCents(amount);
  const rateBasisPoints = Math.round(Number(ratePercent) * 100); // 10% -> 1000 bp
  const commissionCents = Math.round((grossCents * rateBasisPoints) / 10_000);
  return {
    amount: fromCents(grossCents),
    commission: fromCents(commissionCents),
    providerEarning: fromCents(grossCents - commissionCents),
  };
};
