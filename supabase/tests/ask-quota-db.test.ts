// ask_quota_reserve + ask_quota_refund on every repo migration in an in-memory Postgres (PGlite): a refund gives back
// exactly the unit of its own reservation, once; refused questions issue nothing to refund; unknown, repeated or expired
// ids change nothing; many refunds cannot give back more than was reserved; everything stays service role only.
// Placeholder subjects only; no network.
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { fuzzystrmatch } from '@electric-sql/pglite/contrib/fuzzystrmatch';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { aiConfig } from '../functions/_shared/ai.config.ts';
import { refundQuestion, reserveQuestion } from '../functions/ask/quota.ts';

const migrations = join(import.meta.dirname, '..', 'migrations');
const db = new PGlite({ extensions: { vector, pg_trgm, fuzzystrmatch, unaccent } });
const as = async <T>(role: 'anon' | 'authenticated' | 'service_role', run: () => Promise<T>): Promise<T> => {
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
};
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.query<T>(sql, params)).rows[0]!;

/** The RPC the Edge Function calls, run as the service role, through the function's own reply parsers. */
const rpc = (name: string, args: Record<string, unknown>): Promise<unknown> =>
  as('service_role', async () => {
    if (name === 'ask_quota_reserve') {
      return (await one<{ r: unknown }>('select public.ask_quota_reserve($1, $2, $3) as r', [args.p_user, args.p_user_day_limit, args.p_global_day_limit])).r;
    }
    if (name === 'ask_quota_refund') return (await one<{ r: unknown }>('select public.ask_quota_refund($1, $2, $3) as r', [args.p_reservation, args.p_user_refund_limit, args.p_global_refund_limit])).r;
    throw new Error(name);
  });
const counts = async (user: string) =>
  one<{ u: number; g: number; open: number }>(
    `select (select coalesce(sum(count), 0)::int from public.rate_limits where bucket = 'ask_user_day' and subject = $1) as u,
            (select coalesce(sum(count), 0)::int from public.rate_limits where bucket = 'ask_global_day' and subject = '*') as g,
            (select count(*)::int from public.ask_reservations) as open`,
    [user],
  );

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create function public.rls_auto_enable() returns event_trigger language plpgsql as $f$ begin end $f$;
    create schema extensions; grant usage on schema extensions, public to anon, authenticated, service_role;
    alter database postgres set search_path = "$user", public, extensions; set search_path = "$user", public, extensions;`);
  for (const f of readdirSync(migrations).sort()) await db.exec(readFileSync(join(migrations, f), 'utf8'));
});

beforeEach(async () => {
  await db.exec('delete from public.rate_limits; delete from public.ask_reservations;');
});

test('reserve issues a reservation id; one refund gives back the user and the global unit, a second one nothing', async () => {
  const r = await reserveQuestion(rpc, 'user-a');
  assert.equal(r.status, 'ok');
  assert.ok(r.status === 'ok');
  assert.deepEqual(await counts('user-a'), { u: 1, g: 1, open: 1 });
  const quota = await refundQuestion(rpc, r.id);
  assert.equal(quota?.user_remaining, 20);
  assert.deepEqual(await counts('user-a'), { u: 0, g: 0, open: 0 });
  assert.equal(await refundQuestion(rpc, r.id), null, 'never twice');
  assert.deepEqual(await counts('user-a'), { u: 0, g: 0, open: 0 });
});

test('limit statuses issue no reservation, so there is nothing to refund', async () => {
  for (let i = 0; i < 20; i++) await reserveQuestion(rpc, 'user-b');
  const over = await reserveQuestion(rpc, 'user-b');
  assert.equal(over.status, 'user_limit');
  assert.ok(!('id' in over));
  assert.equal((await counts('user-b')).open, 20);
  await db.exec(`update public.rate_limits set count = 150 where bucket = 'ask_global_day'`);
  const raw = (await rpc('ask_quota_reserve', { p_user: 'user-c', p_user_day_limit: 20, p_global_day_limit: 150 })) as Record<string, unknown>;
  assert.equal(raw.status, 'global_limit');
  assert.equal(raw.reservation, null);
});

test('unknown and expired ids change nothing', async () => {
  const r = await reserveQuestion(rpc, 'user-d');
  assert.ok(r.status === 'ok');
  assert.equal(await refundQuestion(rpc, '00000000-0000-4000-8000-000000000000'), null);
  await db.exec(`update public.ask_reservations set created_at = now() - interval '2 hours'`);
  assert.equal(await refundQuestion(rpc, r.id), null);
  assert.deepEqual(await counts('user-d'), { u: 1, g: 1, open: 1 });
  await assert.rejects(rpc('ask_quota_refund', { p_reservation: null, p_user_refund_limit: 5, p_global_refund_limit: 50 }), /invalid refund arguments/);
});

test('many requests: N refunds (each id several times, plus foreign ids) give back exactly the N reservations, never below zero', async () => {
  const mine = await Promise.all(Array.from({ length: 5 }, () => reserveQuestion(rpc, 'user-e')));
  const other = await reserveQuestion(rpc, 'user-f');
  const ids = mine.map((r) => (r.status === 'ok' ? r.id : assert.fail()));
  const refunded = await Promise.all([...ids, ...ids, ...ids, '00000000-0000-4000-8000-000000000009'].map((id) => refundQuestion(rpc, id)));
  assert.equal(refunded.filter((q) => q !== null).length, 5);
  assert.deepEqual(await counts('user-e'), { u: 0, g: 1, open: 1 }, 'the other user’s unit is still counted');
  assert.ok(other.status === 'ok');
  // the counters cannot be driven negative even if a counter row was reset under an open reservation
  await db.exec(`update public.rate_limits set count = 0`);
  assert.notEqual(await refundQuestion(rpc, other.id), null);
  const c = await counts('user-f');
  assert.deepEqual([c.u, c.g], [0, 0]);
});

test('the table and the refund stay service role only; the table has no direct access even for the service role', async () => {
  for (const role of ['anon', 'authenticated'] as const) {
    await assert.rejects(as(role, () => db.exec(`select public.ask_quota_refund('00000000-0000-4000-8000-000000000000', 5, 50)`)), /permission denied/);
    await assert.rejects(as(role, () => db.exec(`select public.ask_quota_reserve('x', 20, 150)`)), /permission denied/);
    await assert.rejects(as(role, () => db.exec('select * from public.ask_reservations')), /permission denied/);
  }
  await assert.rejects(as('service_role', () => db.exec('select * from public.ask_reservations')), /permission denied/);
  await assert.rejects(as('service_role', () => db.exec(`insert into public.ask_reservations (subject, window_start) values ('x', now())`)), /permission denied/);
});

test('daily refund caps: past the per-user cap (or the global one) the unit stays counted; caps come from config', async () => {
  const { userPerDay, globalPerDay } = aiConfig.ask.quota.refunds;
  assert.ok(userPerDay > 0 && userPerDay < aiConfig.ask.quota.userPerDay);
  assert.ok(globalPerDay >= userPerDay && globalPerDay < aiConfig.ask.quota.globalPerDay);
  const ids: string[] = [];
  for (let i = 0; i <= userPerDay; i++) {
    const r = await reserveQuestion(rpc, 'user-g');
    ids.push(r.status === 'ok' ? r.id : assert.fail());
  }
  const out = [];
  for (const id of ids) out.push(await refundQuestion(rpc, id));
  assert.equal(out.filter((q) => q !== null).length, userPerDay);
  assert.equal(out.at(-1), null, 'the one past the cap is not refunded');
  assert.deepEqual(await counts('user-g'), { u: 1, g: 1, open: 1 });
  // the global cap, independent of the subject
  await db.exec(`update public.rate_limits set count = ${globalPerDay} where bucket = 'ask_refund_global_day'`);
  const r = await reserveQuestion(rpc, 'user-h');
  assert.ok(r.status === 'ok');
  assert.equal(await refundQuestion(rpc, r.id), null);
  assert.deepEqual(await counts('user-h'), { u: 1, g: 2, open: 2 });
});

test('a refund carries today’s state even for a reservation counted yesterday', async () => {
  const r = await reserveQuestion(rpc, 'user-i');
  assert.ok(r.status === 'ok');
  await db.exec(`update public.ask_reservations set window_start = window_start - interval '1 day';
                 update public.rate_limits set window_start = window_start - interval '1 day'`);
  await reserveQuestion(rpc, 'user-i'); // today's unit
  const q = await refundQuestion(rpc, r.id);
  assert.equal(q?.user_remaining, 19, 'today: one counted');
  assert.ok(Date.parse(q!.resets_at) > Date.now());
});
