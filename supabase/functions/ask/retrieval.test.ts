// Retrieval of `ask` (run with: npm run test:functions). No network: fetch is faked; the records are placeholders.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiConfig } from '../_shared/ai.config.ts';
import { gateConfig } from '../_shared/gate.config.ts';
import { catalogConfig } from '../_shared/ui-catalog/catalog.config.ts';
import { askResponseSchema } from '../_shared/ui-catalog/schemas.ts';
import { findEntities, type SynonymRow } from './entities.ts';
import { createHandler } from './handler.ts';
import { buildContext, type ContextDoc } from './retrieval.ts';
import { moment, toSourceRef } from './sources.ts';

const doc = (id: number, over: Partial<ContextDoc> = {}): ContextDoc => ({
  id,
  source_id: 'test',
  source_name: 'Тестове джерело',
  doc_type: 'transcript',
  question: null,
  key_facts: `Підсумок ${id}`,
  text_clean: `Текст-заглушка ${id}`,
  language: 'ru',
  url: `https://example.org/v?t=${id}`,
  media_title: 'Відео',
  timestamp_start: 754,
  timestamp_end: 800,
  date: '2024-03-01',
  date_approx: true,
  speaker_roles: [],
  crops: ['sweet_cherry'],
  content_hash: `h${id}`,
  neighbor_of: null,
  ...over,
});

const synonyms: SynonymRow[] = [
  { entity_type: 'rootstock', canonical: 'ВСЛ-2', variants: ['ВСЛ2', 'VSL-2'] },
  { entity_type: 'rootstock', canonical: 'ВСЛ-2.2', variants: ['ВСЛ 2.2'] },
  { entity_type: 'variety', canonical: 'Summit', variants: ['Саммит', 'Самміт'] },
  { entity_type: 'term', canonical: 'кербовка', variants: ['кирбовка'] },
];

test('entity hints: whole words, any spelling, longest match wins (ВСЛ-2.2 is not ВСЛ-2)', () => {
  const names = (q: string): string[] => findEntities(q, synonyms, 10).map((e) => e.name);
  assert.deepEqual(names('самміт на vsl-2, КИРБОВКА?'), ['Summit', 'ВСЛ-2', 'кербовка']);
  assert.deepEqual(names('що кращe: ВСЛ-2.2 чи ні'), ['ВСЛ-2.2']);
  assert.deepEqual(names('ВСЛ-2.2 або ВСЛ2'), ['ВСЛ-2.2', 'ВСЛ-2']);
  assert.deepEqual(names('саммитовий сорт'), []); // not a whole word
  assert.equal(findEntities('самміт всл2 кербовка', synonyms, 2).length, 2);
  assert.deepEqual(findEntities('x', [null as unknown as SynonymRow], 5), []);
});

test('moment: m:ss and h:mm:ss within the contract', () => {
  assert.equal(moment(0), '0:00');
  assert.equal(moment(754), '12:34');
  assert.equal(moment(3725), '1:02:05');
  assert.equal(moment(null), null);
  assert.equal(moment(-1), null);
  assert.equal(moment(90_000), null);
});

test('source refs: summary cut like the search snippet, empty summary valid, no https link = not a source', () => {
  const long = 'слово '.repeat(100);
  const cut = toSourceRef(doc(1, { key_facts: long }));
  assert.ok(cut?.summary?.endsWith('…'));
  assert.ok(cut!.summary!.length <= catalogConfig.summaryChars + 1);
  assert.equal(toSourceRef(doc(2, { key_facts: '  ' }))?.summary, null);
  assert.equal(toSourceRef(doc(3, { media_title: '', timestamp_start: null }))?.time, null);
  assert.equal(toSourceRef(doc(4, { url: 'http://example.org/x' })), null);
  assert.equal(toSourceRef(doc(5, { url: null })), null);
  const ref = toSourceRef(doc(6, { source_name: 'я'.repeat(500) }));
  assert.equal(ref?.source_name.length, catalogConfig.maxTextChars);
  assert.ok(!JSON.stringify(ref).includes('Текст-заглушка')); // never the text
});

test('context: search rank order, neighbours last, identical texts once with both ids, uncitable records dropped', () => {
  const context = buildContext(
    [30, 10, 20],
    [
      doc(9, { neighbor_of: [10] }),
      doc(10),
      doc(20, { content_hash: 'h30' }),
      doc(29, { neighbor_of: [30] }),
      doc(30),
      doc(40, { url: null }),
    ],
  );
  assert.deepEqual(context.map((e) => [e.doc.id, e.source_ids]), [[30, [30, 20]], [10, [10]], [29, [29]], [9, [9]]]);
  assert.deepEqual(context[0]!.refs.map((s) => s.id), [30, 20]);
});

const ok = (b: unknown): Response => new Response(JSON.stringify(b));
const vector = Array(aiConfig.embedding.dimensions).fill(0.5);

const setup = (o: { rows?: unknown; context?: () => Response; reserve?: string; gemini?: number; synonyms?: () => Response; model?: () => Promise<Response>; groqKey?: string } = {}) => {
  const urls: string[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const logs: Record<string, unknown>[] = [];
  let gemini = 0;
  const fakeFetch = (async (url: unknown, init: RequestInit) => {
    const u = String(url);
    urls.push(u);
    if (u.includes(':generateContent')) {
      if (o.model) return o.model();
      const reply = { claims: [{ id: 'c1', text: 'Коротке твердження.', source_ids: [1], qualifier: null }], blocks: [{ view: 'answer', props: { claim_ids: ['c1'], emphasis: null } }] };
      return ok({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } });
    }
    if (u.includes('generativelanguage')) {
      gemini++;
      return o.gemini ? new Response('no', { status: o.gemini }) : ok({ embedding: { values: vector } });
    }
    const name = u.split('/rest/v1/')[1]!.replace('rpc/', '');
    calls.push({ name, args: (init.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown> });
    if (name.startsWith('synonyms')) return o.synonyms ? o.synonyms() : ok(synonyms);
    switch (name) {
      case 'ask_quota_reserve':
        return ok({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-05T00:00:00+00:00', reservation: '00000000-0000-4000-8000-000000000001' });
      case 'ask_quota_refund':
        return ok({ refunded: true, status: 'ok', user_used: 0, global_used: 0, resets_at: '2026-12-05T00:00:00+00:00' });
      case 'gate_embedding_get':
        return ok(null);
      case 'ask_embedding_reserve':
        return ok(o.reserve ?? 'ok');
      case 'search_documents':
        return ok(o.rows ?? [{ id: 2 }, { id: 1 }]);
      case 'ask_context':
        return o.context ? o.context() : ok({ documents: [doc(1), doc(2), doc(3, { neighbor_of: [2] })], disputes: [] });
      default:
        return new Response(null, { status: 204 });
    }
  }) as typeof fetch;
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'k', hmacSecret: 's', geminiKey: 'g', groqKey: o.groqKey ?? '', extraOrigins: [] },
    fetch: fakeFetch,
    log: (e) => logs.push(e),
    sleep: async () => {},
  });
  const ask = async (question = 'Саммит на ВСЛ-2') => {
    const res = await handler(new Request('https://x/ask', { method: 'POST', body: JSON.stringify({ question }), headers: { 'cf-connecting-ip': '1.2.3.4' } }));
    assert.equal(res.status, 200);
    return askResponseSchema.parse(await res.json());
  };
  const call = (name: string) => calls.find((c) => c.name === name);
  return { ask, call, calls, logs, urls, gemini: () => gemini };
};

test('Gemini only: when it fails the answer is ai_unavailable and Groq is never called, even with its key set', async () => {
  assert.deepEqual(aiConfig.ask.providers, ['gemini']);
  for (const [model, code] of [
    // 429 / 5xx / timeout: one retry on the same model (#35), so two codes and two calls
    [async () => new Response('x', { status: 429 }), ['gemini:rate:429', 'gemini:rate:429']],
    [async () => new Response('x', { status: 500 }), ['gemini:http:500', 'gemini:http:500']],
    [async () => new Response('overloaded', { status: 503 }), ['gemini:http:503', 'gemini:http:503']],
    [async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not json' }] }, finishReason: 'STOP' }] })), ['gemini:invalid']],
    [async () => Promise.reject(new DOMException('t', 'TimeoutError')), ['gemini:timeout', 'gemini:timeout']],
  ] as const) {
    const t = setup({ model, groqKey: 'made-up' });
    const r = await t.ask();
    assert.equal(r.status, 'ai_unavailable');
    assert.deepEqual([r.claims, r.blocks, r.sources], [[], [], []]);
    assert.deepEqual(t.logs.at(-1)!.attempts, code);
    assert.equal(t.urls.filter((u) => u.includes(':generateContent')).length, code.length);
    assert.ok(!t.urls.some((u) => u.includes('groq')));
    assert.equal(t.call('ask_log_add')!.args.p_provider, 'none');
    assert.deepEqual(t.call('ask_log_add')!.args.p_attempts, code); // the record keeps the reason, as a code only
    assert.ok(!JSON.stringify([t.call('ask_log_add')!.args, t.logs]).match(/overloaded|not json/), 'no response body');
  }
});

test('retrieval: quota first, then the ask budget, a server-built search, context; the answer cites what was given', async () => {
  const t = setup();
  const r = await t.ask();
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.claims.map((c) => c.source_ids), [[2]]); // source number 1 = the first found record
  assert.deepEqual(r.sources.map((s) => s.id), [2]);
  assert.equal(r.sources[0]!.time, '12:34');
  assert.equal(t.calls[0]!.name, 'ask_quota_reserve');
  const b = gateConfig.embedding.budget;
  assert.deepEqual(t.call('ask_embedding_reserve')!.args, { p_minute_limit: b.askPerMinute, p_ask_day_limit: b.askReserved, p_total_day_limit: b.dailyTotal });
  assert.ok(!t.call('gate_embedding_reserve')); // never the budget of `search`
  const s = t.call('search_documents')!.args;
  assert.deepEqual(Object.keys(s).sort(), ['filters', 'query_embedding', 'query_text', 'result_limit']);
  assert.deepEqual(s.filters, { exclude_low_info: true });
  assert.equal(s.result_limit, aiConfig.ask.retrieval.topK);
  assert.equal((s.query_embedding as number[]).length, aiConfig.embedding.dimensions);
  assert.deepEqual(t.call('ask_context')!.args, { p_ids: [2, 1], p_neighbors: aiConfig.ask.retrieval.neighbors });
  assert.equal(t.gemini(), 1);
  const log = t.logs.at(-1)!;
  assert.deepEqual([log.vectors, log.sources, log.context, log.hints, log.provider], ['fresh', 1, 3, 2, 'gemini']);
  assert.deepEqual(t.call('ask_log_add')!.args, { p_question: 'Саммит на ВСЛ-2', p_source_ids: [2], p_provider: 'gemini', p_not_found: false, p_name_flag: false, p_attempts: [] });
  assert.ok(!JSON.stringify([t.logs, r]).includes('Текст-заглушка'));
  assert.ok(!JSON.stringify(t.logs).includes('Саммит'));
});

test('config: the top-k fits the response and the ask budget fits the daily total', () => {
  assert.ok(aiConfig.ask.retrieval.topK >= 12 && aiConfig.ask.retrieval.topK <= catalogConfig.maxSources);
  assert.ok(gateConfig.embedding.budget.askReserved >= aiConfig.ask.quota.globalPerDay);
});

test('no vector (budget or provider trouble): full-text + trigram search; a transient failure releases the ask budget', async () => {
  const spent = setup({ reserve: 'budget' });
  assert.equal((await spent.ask()).sources.length, 1);
  assert.equal(spent.call('search_documents')!.args.query_embedding, null);
  assert.equal(spent.gemini(), 0);
  const down = setup({ gemini: 500 });
  await down.ask();
  assert.ok(down.call('ask_embedding_release'));
  assert.ok(!down.call('gate_embedding_release'));
  const limited = setup({ gemini: 429 });
  await limited.ask();
  assert.ok(limited.call('gate_embedding_breaker_trip'));
});

test('nothing found: not_found without sources and without a context call', async () => {
  const t = setup({ rows: [] });
  const r = await t.ask('як вирощувати манго');
  assert.equal(r.status, 'not_found');
  assert.deepEqual(r.sources, []);
  assert.ok(!t.call('ask_context'));
});

test('missing hints cost nothing; a failed retrieval answers ai_unavailable with the quota state', async () => {
  const noHints = setup({ synonyms: () => new Response('x', { status: 500 }) });
  assert.equal((await noHints.ask()).sources.length, 1);
  for (const context of [() => new Response('boom', { status: 500 }), () => ok({ nope: 1 })]) {
    const t = setup({ context });
    const r = await t.ask();
    assert.equal(r.status, 'ai_unavailable');
    assert.deepEqual(r.sources, []);
    assert.equal(r.quota.user_remaining, aiConfig.ask.quota.userPerDay, 'ai_unavailable: the unit is given back');
    assert.ok(t.call('ask_quota_refund'));
    assert.deepEqual(t.logs.map((l) => l.ev), ['error', 'ask']);
  }
  const broken = setup({ rows: { message: 'x' } });
  assert.equal((await broken.ask()).status, 'ai_unavailable');
});
