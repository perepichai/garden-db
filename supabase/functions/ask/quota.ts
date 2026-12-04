// The daily AI quota: the atomic reservation in the database and the quota state every `ask` response carries.
import { aiConfig } from '../_shared/ai.config.ts';
import { Unavailable, type serviceRpc } from '../_shared/edge.ts';
import type { Quota } from '../_shared/ui-catalog/schemas.ts';

export type Reservation = { status: 'ok' | 'user_limit' | 'global_limit'; quota: Quota };

const STATUSES = ['ok', 'user_limit', 'global_limit'] as const;

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** Reads the reply of `ask_quota_reserve`. Anything unexpected is `Unavailable`: no reservation, no LLM call. */
export const toReservation = (reply: unknown): Reservation => {
  const r = (typeof reply === 'object' && reply !== null ? reply : {}) as Record<string, unknown>;
  const status = STATUSES.find((s) => s === r.status);
  const resets = typeof r.resets_at === 'string' ? Date.parse(r.resets_at) : Number.NaN;
  if (!status || !isCount(r.user_used) || !isCount(r.global_used) || Number.isNaN(resets)) throw new Unavailable();
  const { userPerDay, globalPerDay } = aiConfig.ask.quota;
  return {
    status,
    quota: {
      user_remaining: Math.max(userPerDay - r.user_used, 0),
      user_limit: userPerDay,
      global_exhausted: r.global_used >= globalPerDay,
      resets_at: new Date(resets).toISOString(), // the database writes «+00:00»; the contract is «…Z»
    },
  };
};

/** Check + count for one question, in one database transaction. Call BEFORE anything that costs provider quota. */
export const reserveQuestion = async (rpc: ReturnType<typeof serviceRpc>, user: string): Promise<Reservation> => {
  const { userPerDay, globalPerDay } = aiConfig.ask.quota;
  return toReservation(
    await rpc('ask_quota_reserve', { p_user: user, p_user_day_limit: userPerDay, p_global_day_limit: globalPerDay }),
  );
};
