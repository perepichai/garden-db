// Unit tests for `ask` (run with: npm run test:functions). No network, no Deno: fetch is faked. The SQL of
// ask_quota_reserve itself is not run here; the fake mirrors its contract.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { aiConfig } from '../_shared/ai.config.ts';
import { catalogConfig } from '../_shared/ui-catalog/catalog.config.ts';
import { askResponseSchema, type AskResponse } from '../_shared/ui-catalog/schemas.ts';
import { createHandler } from './handler.ts';
import { parseQuestion } from './parse.ts';
import { toReservation } from './quota.ts';

const { userPerDay, globalPerDay } = aiConfig.ask.quota;

interface Options {
  userUsed?: number;
  globalUsed?: number;
  reply?: () => Response | Promise<Response>;
  /** Answers of the retrieval calls, by RPC / table name. */
  backend?: Record<string, () => Response | Promise<Response>>;
}

const setup = (o: Options = {}) => {
  const state = { user: o.userUsed ?? 0, global: o.globalUsed ?? 0 };
  const rpc: { name: string; args: Record<string, unknown> }[] = [];
  const signals: unknown[] = [];
  const other: { name: string; args: Record<string, unknown> }[] = [];
  const logs: Record<string, unknown>[] = [];
  const fakeFetch = (async (url: unknown, init: RequestInit) => {
    const name = String(url).split('/rpc/')[1] ?? String(url);
    const args = (init.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    if (name !== 'ask_quota_reserve') {
      other.push({ name, args });
      const answer = o.backend?.[name.split('?')[0]!.split('/').at(-1)!];
      if (answer) return answer();
      return new Response(JSON.stringify(name.includes('search_documents') || name.includes('synonyms') ? [] : null));
    }
    rpc.push({ name, args });
    signals.push(init.signal);
    if (o.reply) return o.reply();
    const status = state.global >= Number(args.p_global_day_limit) ? 'global_limit' : state.user >= Number(args.p_user_day_limit) ? 'user_limit' : 'ok';
    if (status === 'ok') {
      state.user += 1;
      state.global += 1;
    }
    return new Response(JSON.stringify({ status, user_used: state.user, global_used: state.global, resets_at: '2026-12-05T00:00:00+00:00' }));
  }) as typeof fetch;
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'service', hmacSecret: 'secret', geminiKey: 'gemini-key', groqKey: '', extraOrigins: ['https://site.example'] },
    fetch: fakeFetch,
    log: (e) => logs.push(e),
  });
  const post = (body: unknown, headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.7' }) =>
    handler(new Request('https://x/ask', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { handler, post, rpc, other, logs, signals };
};

const read = async (res: Response): Promise<AskResponse> => askResponseSchema.parse(await res.json());

test('config: owner limits, one question cap everywhere', () => {
  assert.equal(userPerDay, 20);
  assert.equal(globalPerDay, 150);
  assert.equal(parseQuestion({ question: 'я'.repeat(catalogConfig.maxQuestionChars) })?.length, catalogConfig.maxQuestionChars);
  assert.equal(parseQuestion({ question: 'я'.repeat(catalogConfig.maxQuestionChars + 1) }), null);
});

test('parseQuestion: normalizes, drops unknown fields, rejects bad input', () => {
  assert.equal(parseQuestion({ question: '  калій\n  восени ', limit: 99 }), 'калій восени');
  for (const bad of [null, [], 'калій', {}, { question: 5 }, { question: '   ' }, { q: 'калій' }]) assert.equal(parseQuestion(bad), null);
});

test('a question is reserved (limits from config) and, with nothing retrieved, answered not_found with the quota state', async () => {
  const t = setup();
  const res = await t.post({ question: 'калій', p_user_day_limit: 1000000 });
  assert.equal(res.status, 200);
  const b = await read(res);
  assert.equal(b.status, 'not_found');
  assert.deepEqual(b.quota, { user_remaining: userPerDay - 1, user_limit: userPerDay, global_exhausted: false, resets_at: '2026-12-05T00:00:00.000Z' });
  assert.equal(t.rpc.length, 1);
  assert.equal(t.rpc[0].name, 'ask_quota_reserve');
  assert.deepEqual(Object.keys(t.rpc[0].args).sort(), ['p_global_day_limit', 'p_user', 'p_user_day_limit']);
  assert.equal(t.rpc[0].args.p_user_day_limit, userPerDay);
  assert.equal(t.rpc[0].args.p_global_day_limit, globalPerDay);
});

test('user limit: question limit+1 of a day is rejected with user_limit_reached', async () => {
  const t = setup();
  let last!: AskResponse;
  for (let i = 0; i < userPerDay; i++) last = await read(await t.post({ question: 'калій' }));
  assert.equal(last.status, 'not_found');
  assert.equal(last.quota.user_remaining, 0);
  const over = await read(await t.post({ question: 'калій' }));
  assert.equal(over.status, 'user_limit_reached');
  assert.equal(over.quota.user_remaining, 0);
  assert.equal(over.quota.global_exhausted, false);
});

test('global limit: global_limit_reached, also when the user has questions left; the last one flags global_exhausted', async () => {
  const last = await read(await setup({ globalUsed: globalPerDay - 1 }).post({ question: 'калій' }));
  assert.equal(last.status, 'not_found');
  assert.equal(last.quota.global_exhausted, true);
  const over = await read(await setup({ globalUsed: globalPerDay, userUsed: 3 }).post({ question: 'калій' }));
  assert.equal(over.status, 'global_limit_reached');
  assert.equal(over.quota.user_remaining, userPerDay - 3);
});

test('invalid requests are rejected before anything is counted', async () => {
  const t = setup();
  const ip = { 'cf-connecting-ip': '1.2.3.4' };
  assert.equal((await t.post({ question: '' })).status, 400);
  assert.equal((await t.post('{not json')).status, 400);
  assert.equal((await t.post({ question: 'я'.repeat(501) })).status, 400);
  assert.equal((await t.post({ question: 'a', pad: 'x'.repeat(5000) })).status, 413);
  assert.equal((await t.post({ question: 'a' }, { ...ip, origin: 'https://evil.example' })).status, 403);
  assert.equal((await t.handler(new Request('https://x/ask', { method: 'GET' }))).status, 405);
  const pre = await t.handler(new Request('https://x/ask', { method: 'OPTIONS', headers: { origin: 'http://localhost:4200' } }));
  assert.equal(pre.status, 204);
  assert.equal(t.rpc.length, 0);
  const site = await t.post({ question: 'a' }, { ...ip, origin: 'https://site.example' });
  assert.equal(site.headers.get('access-control-allow-origin'), 'https://site.example');
});

test('identity: HMAC of the trusted header only; no address = one shared subject; nothing private in args or logs', async () => {
  const t = setup();
  await t.post({ question: 'секретне питання' }, { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.9' });
  await t.post({ question: 'секретне питання' }, { 'x-forwarded-for': '198.51.100.9' });
  assert.match(String(t.rpc[0].args.p_user), /^[0-9a-f]{32}$/);
  assert.equal(t.rpc[1].args.p_user, 'no-ip');
  const dump = JSON.stringify([t.rpc, t.logs]);
  for (const secret of ['203.0.113.7', '198.51.100.9', 'секретне', 'service', 'secret']) assert.ok(!dump.includes(secret), secret);
});

test('fail closed: backend error or unexpected quota reply = generic 503, no details', async () => {
  const replies = [
    () => new Response('relation "x" does not exist', { status: 500 }),
    () => new Response('true'),
    () => new Response(JSON.stringify({ status: 'ok' })),
    () => new Response('not json'),
  ];
  for (const reply of replies) {
    const res = await setup({ reply }).post({ question: 'калій' });
    assert.equal(res.status, 503);
    assert.equal(await res.text(), JSON.stringify({ error: 'unavailable' }));
  }
  assert.throws(() => toReservation({ status: 'maybe', user_used: 0, global_used: 0, resets_at: '2026-12-05T00:00:00Z' }));
});

test('fail closed: a fetch that throws or times out = the same 503, and the call carries a timeout signal', async () => {
  const failures = [new TypeError('fetch failed: connect ECONNREFUSED'), new DOMException('timed out', 'TimeoutError')];
  for (const failure of failures) {
    const t = setup({ reply: () => Promise.reject(failure) });
    const res = await t.post({ question: 'калій' });
    assert.equal(res.status, 503);
    assert.equal(await res.text(), JSON.stringify({ error: 'unavailable' }));
    assert.ok(t.signals[0] instanceof AbortSignal);
    assert.deepEqual(t.logs.map((l) => [l.ev, l.kind]), [['error', 'backend']]);
  }
});

test('the cap counts the question as typed: NFKC lengthening does not turn it into a 400', async () => {
  const typed = '№…' + 'я'.repeat(catalogConfig.maxQuestionChars - 2);
  assert.equal(typed.length, catalogConfig.maxQuestionChars);
  assert.equal(parseQuestion({ question: `  ${typed}  ` })?.length, catalogConfig.maxQuestionChars + 3);
  assert.equal((await setup().post({ question: typed })).status, 200);
  assert.equal(parseQuestion({ question: typed + 'я' }), null);
  assert.equal(parseQuestion({ question: '…'.repeat(400) }), null); // 1,200 characters after NFKC
});

test('deno.json maps zod to the same exact version as the root package.json', () => {
  const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
  assert.equal(read('./deno.json').imports.zod, `npm:zod@${read('../../../package.json').dependencies.zod}`);
});
