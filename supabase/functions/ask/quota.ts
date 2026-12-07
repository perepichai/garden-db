// The daily AI quota: the atomic reservation in the database, its one-time refund, and the quota state every `ask`
// response carries.
import { aiConfig } from '../_shared/ai.config.ts';
import { Unavailable, type serviceRpc } from '../_shared/edge.ts';
import type { Quota } from '../_shared/ui-catalog/schemas.ts';

/** `id` = the reservation to refund; only an `ok` reservation has one (a refused question counted nothing). */
export type Reservation = { status: 'ok'; id: string; quota: Quota } | { status: 'user_limit' | 'global_limit'; quota: Quota };

const STATUSES = ['ok', 'user_limit', 'global_limit'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** The quota state from the counters of a reply. Anything unexpected is `Unavailable`. */
const toQuota = (r: Record<string, unknown>): Quota => {
  const resets = typeof r.resets_at === 'string' ? Date.parse(r.resets_at) : Number.NaN;
  if (!isCount(r.user_used) || !isCount(r.global_used) || Number.isNaN(resets)) throw new Unavailable();
  const { userPerDay, globalPerDay } = aiConfig.ask.quota;
  return {
    user_remaining: Math.max(userPerDay - r.user_used, 0),
    user_limit: userPerDay,
    global_exhausted: r.global_used >= globalPerDay,
    resets_at: new Date(resets).toISOString(), // the database writes «+00:00»; the contract is «…Z»
  };
};

const asRecord = (reply: unknown): Record<string, unknown> =>
  (typeof reply === 'object' && reply !== null ? reply : {}) as Record<string, unknown>;

/** Reads the reply of `ask_quota_reserve`. Anything unexpected is `Unavailable`: no reservation, no LLM call. */
export const toReservation = (reply: unknown): Reservation => {
  const r = asRecord(reply);
  const status = STATUSES.find((s) => s === r.status);
  if (!status) throw new Unavailable();
  const quota = toQuota(r);
  if (status !== 'ok') return { status, quota };
  // a counted question without a reservation id could never be refunded: fail loudly, before any LLM call
  if (typeof r.reservation !== 'string' || !UUID.test(r.reservation)) throw new Unavailable();
  return { status, id: r.reservation, quota };
};

/** Check + count for one question, in one database transaction. Call BEFORE anything that costs provider quota. */
export const reserveQuestion = async (rpc: ReturnType<typeof serviceRpc>, user: string): Promise<Reservation> => {
  const { userPerDay, globalPerDay } = aiConfig.ask.quota;
  return toReservation(
    await rpc('ask_quota_reserve', { p_user: user, p_user_day_limit: userPerDay, p_global_day_limit: globalPerDay }),
  );
};

/**
 * Gives back the user + global unit of one reservation (`ask_quota_refund`; the database makes it once at most, within
 * the daily refund caps). Today's quota state after the refund, or null when nothing was refunded (unknown, already
 * refunded or expired id, or a cap reached).
 */
export const refundQuestion = async (rpc: ReturnType<typeof serviceRpc>, id: string): Promise<Quota | null> => {
  const { userPerDay, globalPerDay } = aiConfig.ask.quota.refunds;
  const r = asRecord(
    await rpc('ask_quota_refund', { p_reservation: id, p_user_refund_limit: userPerDay, p_global_refund_limit: globalPerDay }),
  );
  if (r.refunded === false) return null;
  if (r.refunded !== true || r.status !== 'ok') throw new Unavailable();
  return toQuota(r);
};
