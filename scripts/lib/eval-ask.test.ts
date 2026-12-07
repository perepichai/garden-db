// The manual AI check (run with: npm run test:functions). No network: replies come from the shared fixtures and from the
// real `ask` handler with a fake backend.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createHandler } from '../../supabase/functions/ask/handler.ts';
import { aiConfig } from '../../supabase/functions/_shared/ai.config.ts';
import { fixtures } from '../../supabase/functions/_shared/ui-catalog/fixtures.ts';
import { INTENTS, judge, readQueries, runQueries, type AskQuery } from './eval-ask.ts';

const set = readQueries(JSON.parse(readFileSync(new URL('../../eval/ask-queries.json', import.meta.url), 'utf8')));
const query = (over: Partial<AskQuery> = {}): AskQuery => ({ id: 'q', intent: 'answer', question: 'калій', expect: { status: 'ok', views: ['answer'] }, ...over });
const offTopic = query({ intent: 'not_found', expect: { status: 'not_found', reason: 'any' } });

test('the question set: every intent, the Stage 6 checks, one day of one user', () => {
  for (const intent of INTENTS) assert.ok(set.some((q) => q.intent === intent), intent);
  assert.equal(set.length, 20);
  assert.ok(set.length <= aiConfig.ask.quota.userPerDay);
  assert.ok(set.some((q) => q.question === 'як вирощувати манго' && q.expect.status === 'not_found'));
  assert.ok(set.some((q) => q.conflict) && set.some((q) => q.clarified !== undefined));
  assert.throws(() => readQueries({ questions: [query(), query()] }), /bad question/);
  assert.throws(() => readQueries({}), /no questions/);
});

test('judge: contract breaks and answered off-topic questions fail; model choices only warn', () => {
  assert.deepEqual(judge(query(), fixtures.answer).failures, []);
  assert.deepEqual(judge(query(), fixtures.answer).warnings, []);
  assert.deepEqual(judge(offTopic, fixtures.not_found).failures, []);
  assert.match(judge(offTopic, fixtures.answer).failures.join(), /off-topic/);
  assert.match(judge(query(), fixtures.not_found).warnings.join(), /should cover/);
  assert.match(judge(query({ conflict: true }), fixtures.answer).warnings.join(), /disputes/);
  assert.match(judge(query({ clarified: 2 }), fixtures.answer).warnings.join(), /clarification/);
  assert.match(judge(query(), { status: 'ok' }).failures.join(), /not an AskResponse/);
  const uncited = { ...fixtures.answer, sources: [] };
  assert.ok(judge(query(), uncited).failures.length > 0);
  const linked = { ...fixtures.answer, claims: fixtures.answer.claims.map((c) => ({ ...c, text: 'див. https://x.example' })) };
  assert.match(judge(query(), linked).failures.join(), /link or markup/);
});

test('run: stops instead of wasting quota', async () => {
  const many = [1, 2, 3, 4].map((i) => query({ id: `q${i}` }));
  for (const [reply, asked, why] of [
    [{ http: 503, body: null }, 0, /HTTP 503/],
    [{ http: 200, body: fixtures.user_limit_reached }, 1, /user_limit_reached/],
    [{ http: 200, body: fixtures.ai_unavailable }, 2, /twice/],
    [{ http: 200, body: {} }, 1, /unreadable/],
  ] as const) {
    let sent = 0;
    const run = await runQueries(many, async () => (sent++, reply));
    assert.equal(run.results.length, asked);
    assert.equal(sent, Math.max(asked, 1));
    assert.match(run.stopped!, why);
  }
});

test('run against the real handler: its reply is read without failures', async () => {
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 's', hmacSecret: 'h', geminiKey: '', groqKey: '', extraOrigins: [] },
    fetch: (async (url: unknown) => {
      const name = String(url).split('/rpc/')[1];
      if (name === 'ask_quota_reserve') return new Response(JSON.stringify({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-06T00:00:00+00:00', reservation: '00000000-0000-4000-8000-000000000001' }));
      return new Response(JSON.stringify(name === 'search_documents' || !name ? [] : null));
    }) as typeof fetch,
    log: () => {},
  });
  const run = await runQueries([offTopic], async (question) => {
    const res = await handler(new Request('https://x/ask', { method: 'POST', body: JSON.stringify({ question }) }));
    return { http: res.status, body: await res.json() };
  });
  assert.equal(run.stopped, null);
  assert.deepEqual([run.results[0].status, run.results[0].failures], ['not_found', []]);
});

test('run against the real handler: an answer of the model is read without failures', async () => {
  const record = { id: 11, source_id: 't', source_name: 'Тестове джерело', doc_type: 'transcript', question: null, key_facts: 'Підсумок', text_clean: 'Текст', language: 'uk', url: 'https://example.org/v?t=10', media_title: 'Відео', timestamp_start: 10, timestamp_end: 20, date: null, date_approx: false, speaker_roles: [], crops: [], content_hash: 'h11', neighbor_of: null };
  const output = { claims: [{ id: 'c1', text: 'Твердження з джерела.', source_ids: [1], qualifier: null }], blocks: [{ view: 'answer', props: { claim_ids: ['c1'], emphasis: null } }] };
  const reply = (x: unknown) => new Response(JSON.stringify(x));
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 's', hmacSecret: 'h', geminiKey: 'k', groqKey: '', extraOrigins: [] },
    fetch: (async (url: unknown) => {
      const target = String(url);
      if (target.includes(':generateContent')) return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] }, finishReason: 'STOP' }] });
      const name = target.split('/rpc/')[1];
      if (name === 'ask_quota_reserve') return reply({ status: 'ok', user_used: 1, global_used: 1, resets_at: '2026-12-08T00:00:00+00:00', reservation: '00000000-0000-4000-8000-000000000001' });
      if (name === 'ask_embedding_reserve') return reply('user_limit');
      if (name === 'search_documents') return reply([{ id: 11 }]);
      if (name === 'ask_context') return reply({ documents: [record], disputes: [] });
      return reply(name ? null : []);
    }) as typeof fetch,
    log: () => {},
  });
  const run = await runQueries([query()], async (question) => {
    const res = await handler(new Request('https://x/ask', { method: 'POST', body: JSON.stringify({ question }) }));
    return { http: res.status, body: await res.json() };
  });
  assert.equal(run.stopped, null);
  assert.deepEqual([run.results[0].status, run.results[0].failures, run.results[0].warnings], ['ok', [], []]);
});
