// Unit tests for `ask` (run with: npm run test:functions). No network, no Deno: fetch is faked. The SQL of
// ask_quota_reserve itself is not run here; the fake mirrors its contract.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { aiConfig } from '../_shared/ai.config.ts';
import { catalogConfig } from '../_shared/ui-catalog/catalog.config.ts';
import { askResponseSchema, type AskResponse } from '../_shared/ui-catalog/schemas.ts';
import { parseAskResponse } from '../_shared/ui-catalog/validate.ts';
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

/** A backend call that never answers: it ends only when its signal aborts. */
const hang = (init: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    const alive = setTimeout(() => reject(new Error('no signal fired')), 5000);
    init.signal!.addEventListener('abort', () => {
      clearTimeout(alive);
      reject(init.signal!.reason);
    });
  });

test('deadline: a stuck retrieval ends the request as ai_unavailable, counted, and still logged', async () => {
  const calls: string[] = [];
  const fake = (async (url: unknown, init: RequestInit) => {
    const name = String(url).split('/rpc/')[1] ?? 'select';
    calls.push(name);
    if (name === 'ask_quota_reserve') {
      return new Response(JSON.stringify({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00+00:00' }));
    }
    if (name === 'ask_log_add') {
      assert.equal(init.signal!.aborted, false, 'the log write has time of its own');
      return new Response(null, { status: 204 });
    }
    if (init.signal!.aborted) throw init.signal!.reason;
    return hang(init);
  }) as typeof fetch;
  const handler = createHandler(
    { env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'service', hmacSecret: 'secret', geminiKey: 'k', groqKey: '', extraOrigins: [] }, fetch: fake, log: () => {} },
    { deadlineMs: 50, logTimeoutMs: 1000 },
  );
  const started = Date.now();
  const res = await handler(new Request('https://x/ask', { method: 'POST', body: JSON.stringify({ question: 'калій' }) }));
  assert.ok(Date.now() - started < 2000, 'cut by the deadline, not by the 8 s call limit');
  const b = await read(res);
  assert.equal(b.status, 'ai_unavailable');
  assert.equal(b.quota.user_remaining, userPerDay - 1);
  assert.equal(calls.at(-1), 'ask_log_add');
});

test('deadline: a stuck model call is cut too, and the log write has its own limit', async () => {
  const names: string[] = [];
  const fake = (async (url: unknown, init: RequestInit) => {
    const target = String(url);
    const name = target.includes(':generateContent') ? 'model' : (target.split('/rpc/')[1] ?? 'select');
    names.push(name);
    const reply = (x: unknown) => new Response(JSON.stringify(x));
    if (name === 'ask_quota_reserve') return reply({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00+00:00' });
    if (name === 'ask_embedding_reserve') return reply('user_limit');
    if (name === 'search_documents') return reply([{ id: 1 }]);
    if (name === 'ask_context') {
      const doc = { id: 1, source_id: 't', source_name: 'Тест', doc_type: 'transcript', question: null, key_facts: 'Підсумок', text_clean: 'Текст', language: 'uk', url: 'https://example.org/v', media_title: null, timestamp_start: null, timestamp_end: null, date: null, date_approx: false, speaker_roles: [], crops: [], content_hash: 'h', neighbor_of: null };
      return reply({ documents: [doc], disputes: [] });
    }
    if (name === 'model' || name === 'ask_log_add') {
      assert.equal(init.signal!.aborted, false, `${name} starts with time left`);
      return hang(init);
    }
    return reply(name === 'select' ? [] : null);
  }) as typeof fetch;
  const logs: Record<string, unknown>[] = [];
  const handler = createHandler(
    { env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'service', hmacSecret: 'secret', geminiKey: 'k', groqKey: '', extraOrigins: [] }, fetch: fake, log: (e) => logs.push(e) },
    { deadlineMs: 300, logTimeoutMs: 100 },
  );
  const started = Date.now();
  const b = await read(await handler(new Request('https://x/ask', { method: 'POST', body: JSON.stringify({ question: 'калій' }) })));
  assert.ok(Date.now() - started < 3000);
  assert.equal(b.status, 'ai_unavailable');
  assert.ok(names.includes('model') && names.includes('ask_log_add'));
  assert.deepEqual(logs.find((e) => e.ev === 'ask')?.attempts, ['gemini:timeout']);
  assert.ok(logs.some((e) => e.ev === 'error' && e.kind === 'ai_log'));
});

test('ALLOWED_ORIGINS: a pasted site address matches its origin; wildcards and non-https entries allow nothing', async () => {
  const logs: Record<string, unknown>[] = [];
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'service', hmacSecret: 'secret', geminiKey: 'k', groqKey: '', extraOrigins: ['https://Owner.github.io/garden-db/', '*', 'https://*.example', 'http://plain.example', 'site.example'] },
    fetch: (async () => assert.fail('a preflight calls nothing')) as unknown as typeof fetch,
    log: (e) => logs.push(e),
  });
  const preflight = (origin: string) => handler(new Request('https://x/ask', { method: 'OPTIONS', headers: { origin } }));
  const ok = await preflight('https://owner.github.io');
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://owner.github.io');
  for (const origin of ['http://plain.example', 'https://a.example', 'https://site.example', 'null']) assert.equal((await preflight(origin)).status, 403);
  assert.ok(logs.some((e) => e.ev === 'bad_allowed_origin'));
});

test('server → client: the site’s own validator keeps an answer of the handler exactly as sent', async () => {
  const record = { id: 11, source_id: 't', source_name: 'Тестове джерело', doc_type: 'transcript', question: null, key_facts: 'Підсумок запису', text_clean: 'Повний текст запису, який не залишає сервер.', language: 'ru', url: 'https://example.org/v?t=10', media_title: 'Відео', timestamp_start: 10, timestamp_end: 20, date: '2024-03-01', date_approx: true, speaker_roles: [], crops: ['sweet_cherry'], content_hash: 'h11', neighbor_of: null };
  const output = { claims: [{ id: 'c1', text: 'Твердження з джерела.', source_ids: [1], qualifier: null }], blocks: [{ view: 'answer', props: { claim_ids: ['c1'], emphasis: null } }] };
  const t = setup({
    backend: {
      search_documents: () => new Response(JSON.stringify([{ id: 11 }])),
      ask_context: () => new Response(JSON.stringify({ documents: [record], disputes: [] })),
      ask_embedding_reserve: () => new Response(JSON.stringify('user_limit')), // full-text only
      'gemini-3.5-flash-lite:generateContent': () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' }] })),
    },
  });
  const res = await t.post({ question: 'калій' });
  const body = await res.text();
  const shown = parseAskResponse(JSON.parse(body));
  assert.equal(shown?.status, 'ok');
  assert.deepEqual(shown, JSON.parse(body));
  assert.deepEqual(shown.sources.map((x) => [x.id, x.url, x.summary]), [[11, record.url, 'Підсумок запису']]);
  assert.ok(!body.includes(record.text_clean));
});
