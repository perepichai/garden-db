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
const MODEL = aiConfig.ask.models.find((m) => m.id === 'gemini')!.model;
const RID = '00000000-0000-4000-8000-000000000001';

interface Options {
  userUsed?: number;
  globalUsed?: number;
  reply?: () => Response | Promise<Response>;
  /** Answers of the retrieval calls, by RPC / table name. */
  backend?: Record<string, () => Response | Promise<Response>>;
  refundReply?: () => Response | Promise<Response>;
  limits?: { deadlineMs: number; logTimeoutMs: number };
}

const setup = (o: Options = {}) => {
  const state = { user: o.userUsed ?? 0, global: o.globalUsed ?? 0 };
  const rpc: { name: string; args: Record<string, unknown> }[] = [];
  const refunds: { name: string; args: Record<string, unknown> }[] = [];
  const signals: unknown[] = [];
  const other: { name: string; args: Record<string, unknown> }[] = [];
  const logs: Record<string, unknown>[] = [];
  const sleeps: number[] = [];
  const open = new Set<string>(); // issued, not yet refunded reservations (mirrors ask_reservations)
  let issued = 0;
  let refunded = 0; // one subject in these tests: mirrors the per-user daily refund cap
  const fakeFetch = (async (url: unknown, init: RequestInit) => {
    const name = String(url).split('/rpc/')[1] ?? String(url);
    const args = (init.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    if (name === 'ask_quota_refund') {
      refunds.push({ name, args });
      if (o.refundReply) return o.refundReply();
      if (!open.has(String(args.p_reservation)) || refunded >= Number(args.p_user_refund_limit)) return new Response(JSON.stringify({ refunded: false }));
      open.delete(String(args.p_reservation));
      refunded += 1;
      state.user -= 1;
      state.global -= 1;
      return new Response(JSON.stringify({ refunded: true, status: 'ok', user_used: state.user, global_used: state.global, resets_at: '2026-12-05T00:00:00+00:00' }));
    }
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
    let reservation: string | null = null;
    if (status === 'ok') {
      state.user += 1;
      state.global += 1;
      reservation = `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}`;
      open.add(reservation);
    }
    return new Response(JSON.stringify({ status, user_used: state.user, global_used: state.global, resets_at: '2026-12-05T00:00:00+00:00', reservation }));
  }) as typeof fetch;
  const handler = createHandler(
    {
      env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'service', hmacSecret: 'secret', geminiKey: 'gemini-key', groqKey: '', extraOrigins: ['https://site.example'] },
      fetch: fakeFetch,
      log: (e) => logs.push(e),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    },
    o.limits,
  );
  const post = (body: unknown, headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.7' }) =>
    handler(new Request('https://x/ask', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { handler, post, rpc, refunds, other, logs, signals, sleeps, state };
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
      return new Response(JSON.stringify({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00+00:00', reservation: RID }));
    }
    if (name === 'ask_quota_refund') {
      assert.equal(init.signal!.aborted, false, 'the refund has time of its own');
      return new Response(JSON.stringify({ refunded: true, status: 'ok', user_used: 0, global_used: 0, resets_at: '2026-12-05T00:00:00+00:00' }));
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
  assert.equal(b.quota.user_remaining, userPerDay, 'ai_unavailable: the unit is given back');
  assert.deepEqual(calls.slice(-2).sort(), ['ask_log_add', 'ask_quota_refund']);
});

test('deadline: a stuck model call is cut too, and the log write has its own limit', async () => {
  const names: string[] = [];
  const fake = (async (url: unknown, init: RequestInit) => {
    const target = String(url);
    const name = target.includes(':generateContent') ? 'model' : (target.split('/rpc/')[1] ?? 'select');
    names.push(name);
    const reply = (x: unknown) => new Response(JSON.stringify(x));
    if (name === 'ask_quota_reserve') return reply({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00+00:00', reservation: RID });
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
      [`${MODEL}:generateContent`]: () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' }] })),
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

// ---------------------------------------------------------------- provider retry (#35) and quota refund (#36)

const RECORD = { id: 11, source_id: 't', source_name: 'Тестове джерело', doc_type: 'transcript', question: null, key_facts: 'Підсумок запису', text_clean: 'Повний текст запису.', language: 'uk', url: 'https://example.org/v?t=10', media_title: 'Відео', timestamp_start: 10, timestamp_end: 20, date: '2024-03-01', date_approx: true, speaker_roles: [], crops: ['sweet_cherry'], content_hash: 'h11', neighbor_of: null };
const OUTPUT = { claims: [{ id: 'c1', text: 'Твердження з джерела.', source_ids: [1], qualifier: null }], blocks: [{ view: 'answer', props: { claim_ids: ['c1'], emphasis: null } }] };
const modelOk = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(OUTPUT) }] }, finishReason: 'STOP' }] }));
const status = (code: number) => () => new Response('{"error":{"message":"overloaded"}}', { status: code });

/** A handler whose retrieval finds one record; the model answers the given replies in order (more calls fail the test). */
const withModel = (replies: (() => Response | Promise<Response>)[], extra: Options = {}) => {
  let calls = 0;
  const t = setup({
    ...extra,
    backend: {
      search_documents: () => new Response(JSON.stringify([{ id: 11 }])),
      ask_context: () => new Response(JSON.stringify({ documents: [RECORD], disputes: [] })),
      ask_embedding_reserve: () => new Response(JSON.stringify('user_limit')),
      [`${MODEL}:generateContent`]: () => (replies[calls++] ?? (() => assert.fail(`unexpected model call ${calls}`)))(),
    },
  });
  return { ...t, calls: () => calls };
};
const askLog = (t: { other: { name: string; args: Record<string, unknown> }[] }) => t.other.filter((c) => c.name === 'ask_log_add').map((c) => c.args);
const timeout = () => Promise.reject(new DOMException('t', 'TimeoutError'));

test('config: Flash-Lite only; two attempts and the pause fit the deadline', () => {
  assert.equal(MODEL, 'gemini-3.5-flash-lite');
  assert.deepEqual(aiConfig.ask.models.filter((m) => aiConfig.ask.providers.includes(m.id)).map((m) => m.model), [MODEL]);
  const gemini = aiConfig.ask.models.find((m) => m.id === 'gemini')!;
  assert.equal(gemini.thinking, 'minimal');
  const { backoffMs, minTimeoutMs, maxRetryAfterMs } = aiConfig.ask.retry;
  assert.ok(backoffMs >= 500 && backoffMs <= 2000);
  assert.ok(2 * gemini.timeoutMs + backoffMs < aiConfig.ask.deadlineMs, 'both attempts fit');
  assert.ok(minTimeoutMs < gemini.timeoutMs);
  assert.equal(maxRetryAfterMs, 3000);
});

test('retry: a timeout, then the same model answers: ok, one counted unit, the timeout recorded, nothing refunded', async () => {
  const t = withModel([timeout, modelOk]);
  const b = await read(await t.post({ question: 'калій' }));
  assert.equal(b.status, 'ok');
  assert.equal(t.calls(), 2);
  assert.deepEqual(t.sleeps, [aiConfig.ask.retry.backoffMs]);
  assert.equal(b.quota.user_remaining, userPerDay - 1);
  assert.equal(t.refunds.length, 0);
  assert.deepEqual(askLog(t).map((a) => [a.p_provider, a.p_attempts]), [['gemini', ['gemini:timeout']]]);
});

test('retry: a 503, then ok; 429 and other 5xx are retried too', async () => {
  for (const code of [503, 429, 500, 502, 504]) {
    const t = withModel([status(code), modelOk]);
    assert.equal((await read(await t.post({ question: 'калій' }))).status, 'ok', String(code));
    assert.equal(t.calls(), 2);
    assert.deepEqual(askLog(t)[0]!.p_attempts, [code === 429 ? 'gemini:rate:429' : `gemini:http:${code}`]);
  }
});

test('no retry on other 4xx or invalid output', async () => {
  for (const [reply, code] of [
    [status(400), 'gemini:http:400'],
    [status(403), 'gemini:http:403'],
    [status(404), 'gemini:http:404'],
    [() => new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS' }] })), 'gemini:invalid'],
  ] as const) {
    const t = withModel([reply]);
    assert.equal((await read(await t.post({ question: 'калій' }))).status, 'ai_unavailable');
    assert.equal(t.calls(), 1);
    assert.deepEqual(t.sleeps, []);
    assert.deepEqual(askLog(t)[0]!.p_attempts, [code]);
  }
});

test('two failures: ai_unavailable, both attempts recorded, exactly one refund of this reservation, quota restored', async () => {
  for (const replies of [[status(503), status(503)], [timeout, timeout], [status(429), timeout]]) {
    const t = withModel(replies);
    const b = await read(await t.post({ question: 'калій' }));
    assert.equal(b.status, 'ai_unavailable');
    assert.equal(t.calls(), 2);
    assert.equal((askLog(t)[0]!.p_attempts as string[]).length, 2);
    assert.equal(t.refunds.length, 1);
    assert.deepEqual(Object.keys(t.refunds[0]!.args).sort(), ['p_global_refund_limit', 'p_reservation', 'p_user_refund_limit']);
    assert.equal(t.refunds[0]!.args.p_reservation, '00000000-0000-4000-8000-000000000001');
    assert.equal(b.quota.user_remaining, userPerDay, 'the response carries the quota after the refund');
    assert.deepEqual([t.state.user, t.state.global], [0, 0]);
    assert.equal(t.logs.find((e) => e.ev === 'ask')?.refunded, true);
  }
});

test('no retry when less than the minimum time of the deadline remains', async () => {
  const { backoffMs, minTimeoutMs } = aiConfig.ask.retry;
  for (const reply of [status(503), timeout]) {
    const t = withModel([reply], { limits: { deadlineMs: backoffMs + minTimeoutMs - 100, logTimeoutMs: 1000 } });
    assert.equal((await read(await t.post({ question: 'калій' }))).status, 'ai_unavailable');
    assert.equal(t.calls(), 1);
    assert.deepEqual(t.sleeps, []);
    assert.equal(t.refunds.length, 1);
  }
});

test('no retry when the provider asks to wait longer than 3 s (Retry-After header or Gemini retryDelay); a short wait is retried', async () => {
  const long = [
    () => new Response('{}', { status: 429, headers: { 'retry-after': '10' } }),
    () => new Response('{"error":{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"17s"}]}}', { status: 429 }),
    () => new Response('{}', { status: 503, headers: { 'retry-after': new Date(Date.now() + 60_000).toUTCString() } }),
  ];
  for (const reply of long) {
    const t = withModel([reply]);
    assert.equal((await read(await t.post({ question: 'калій' }))).status, 'ai_unavailable');
    assert.equal(t.calls(), 1);
  }
  const short = withModel([() => new Response('{}', { status: 503, headers: { 'retry-after': '2' } }), modelOk]);
  assert.equal((await read(await short.post({ question: 'калій' }))).status, 'ok');
  assert.equal(short.calls(), 2);
  assert.deepEqual(short.sleeps, [2000], 'the pause honours the provider’s shorter-than-3-s wait');
});

test('a model call cut by the overall deadline counts as a timeout and is not retried (no room left)', async () => {
  const names: string[] = [];
  const fake = (async (url: unknown, init: RequestInit) => {
    const target = String(url);
    const name = target.includes(':generateContent') ? 'model' : (target.split('/rpc/')[1] ?? 'select');
    names.push(name);
    const reply = (x: unknown) => new Response(JSON.stringify(x));
    if (name === 'ask_quota_reserve') return reply({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00+00:00', reservation: RID });
    if (name === 'ask_quota_refund') return reply({ refunded: true, status: 'ok', user_used: 0, global_used: 0, resets_at: '2026-12-05T00:00:00+00:00' });
    if (name === 'ask_embedding_reserve') return reply('user_limit');
    if (name === 'search_documents') return reply([{ id: 11 }]);
    if (name === 'ask_context') return reply({ documents: [RECORD], disputes: [] });
    if (name === 'model') return hang(init);
    return name === 'ask_log_add' ? new Response(null, { status: 204 }) : reply(name === 'select' ? [] : null);
  }) as typeof fetch;
  const logs: Record<string, unknown>[] = [];
  const sleeps: number[] = [];
  const handler = createHandler(
    { env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'service', hmacSecret: 'secret', geminiKey: 'k', groqKey: '', extraOrigins: [] }, fetch: fake, log: (e) => logs.push(e), sleep: async (ms) => void sleeps.push(ms) },
    { deadlineMs: 300, logTimeoutMs: 500 },
  );
  const b = await read(await handler(new Request('https://x/ask', { method: 'POST', body: JSON.stringify({ question: 'калій' }) })));
  assert.equal(b.status, 'ai_unavailable');
  assert.equal(names.filter((n) => n === 'model').length, 1);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(logs.find((e) => e.ev === 'ask')?.attempts, ['gemini:timeout']);
});

test('the retry sends the same request to the same model', async () => {
  const t = withModel([status(503), modelOk]);
  assert.equal((await read(await t.post({ question: 'калій' }))).status, 'ok');
  const calls = t.other.filter((c) => c.name.includes(':generateContent'));
  assert.deepEqual(calls.map((c) => c.name.split('/').at(-1)), [`${MODEL}:generateContent`, `${MODEL}:generateContent`]);
  assert.deepEqual(calls[0]!.args, calls[1]!.args);
});

test('limit statuses are never refunded (and never recorded)', async () => {
  for (const t of [setup({ userUsed: userPerDay }), setup({ globalUsed: globalPerDay })]) {
    const b = await read(await t.post({ question: 'калій' }));
    assert.match(b.status, /_limit_reached$/);
    assert.equal(t.refunds.length, 0);
    assert.equal(askLog(t).length, 0);
  }
});

test('ok and not_found answers are never refunded', async () => {
  const t = setup(); // nothing retrieved: not_found
  assert.equal((await read(await t.post({ question: 'калій' }))).status, 'not_found');
  const u = withModel([modelOk]);
  assert.equal((await read(await u.post({ question: 'калій' }))).status, 'ok');
  assert.equal(t.refunds.length + u.refunds.length, 0);
});

test('parallel failed requests: each refunds only its own reservation, once; the counters never go below zero', async () => {
  const t = withModel([status(503), status(503)]);
  const n = aiConfig.ask.quota.refunds.userPerDay;
  const answers = await Promise.all(Array.from({ length: n }, () => t.post({ question: 'калій' }).then(read)));
  assert.ok(answers.every((b) => b.status === 'ai_unavailable'));
  assert.equal(t.refunds.length, n);
  assert.equal(new Set(t.refunds.map((r) => r.args.p_reservation)).size, n, 'one refund per reservation');
  assert.deepEqual([t.state.user, t.state.global], [0, 0]);
});

test('a failed refund changes nothing for the user: ai_unavailable with the reserved quota state, logged as a code', async () => {
  for (const refundReply of [() => new Response('boom', { status: 500 }), () => new Response(JSON.stringify({ refunded: 'yes' }))]) {
    const t = withModel([status(503), status(503)], { refundReply });
    const b = await read(await t.post({ question: 'калій' }));
    assert.equal(b.status, 'ai_unavailable');
    assert.equal(b.quota.user_remaining, userPerDay - 1);
    assert.ok(t.logs.some((e) => e.ev === 'error' && e.kind === 'refund'));
  }
  // an already refunded or unknown id: nothing given back, the reserved state stays
  const t = withModel([status(503), status(503)], { refundReply: () => new Response(JSON.stringify({ refunded: false })) });
  assert.equal((await read(await t.post({ question: 'калій' }))).quota.user_remaining, userPerDay - 1);
});

test('an ok reservation without a reservation id fails closed before any model call', async () => {
  assert.throws(() => toReservation({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00Z' }));
  assert.throws(() => toReservation({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00Z', reservation: 'x' }));
  assert.doesNotThrow(() => toReservation({ status: 'user_limit', user_used: 20, global_used: 1, resets_at: '2026-12-05T00:00:00Z', reservation: null }));
});

test('past the daily refund cap a failed question stays counted, and the answer says so', async () => {
  const t = withModel([status(503), status(503)]);
  const cap = aiConfig.ask.quota.refunds.userPerDay;
  let last!: AskResponse;
  for (let i = 0; i <= cap; i++) last = await read(await t.post({ question: 'калій' }));
  assert.equal(last.status, 'ai_unavailable');
  assert.equal(last.quota.user_remaining, userPerDay - 1);
  assert.equal(t.state.user, 1);
  assert.equal(t.logs.at(-1)?.refunded, false);
});
