// Unit tests for the search gate (run with: npm run test:functions). No network, no Deno: fetch is faked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gateConfig } from '../_shared/gate.config.ts';
import { clientSubject, hmacHex, normalizeQuery, normalizeVector, parseRequest } from '../_shared/gate.ts';
import { createHandler } from './handler.ts';

const ok = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200 });
const hdr = (h: Record<string, string>): Headers => new Headers(h);

test('parseRequest: valid search, defaults, dropped unknown fields', () => {
  const p = parseRequest({ action: 'search', q: '  калій  ', options: { weights: {} }, junk: 1 });
  assert.ok(p.ok);
  if (p.ok) {
    assert.equal(p.value.q, 'калій');
    assert.equal(p.value.limit, gateConfig.request.defaultResults);
    assert.equal(p.value.facets, true);
    assert.deepEqual(Object.keys(p.value).sort(), ['action', 'facets', 'filters', 'limit', 'q']); // no options, no junk
  }
});

test('parseRequest: rejects bad input', () => {
  const bad = (b: unknown): boolean => !parseRequest(b).ok;
  assert.ok(bad(null));
  assert.ok(bad([]));
  assert.ok(bad({ action: 'drop' }));
  assert.ok(bad({ action: 'search' }));
  assert.ok(bad({ action: 'search', q: '   ' }));
  assert.ok(bad({ action: 'search', q: 'x'.repeat(501) }));
  assert.ok(!bad({ action: 'search', q: '№' + 'x'.repeat(499) })); // 500 typed, 501 after NFKC
  assert.ok(bad({ action: 'search', q: 'a', limit: 51 }));
  assert.ok(bad({ action: 'search', q: 'a', limit: 1.5 }));
  assert.ok(bad({ action: 'search', q: 'a', limit: '5' }));
  assert.ok(bad({ action: 'search', q: 'a', filters: { is_hidden: ['x'] } })); // unknown key
  assert.ok(bad({ action: 'search', q: 'a', filters: { crops: 'peach' } }));
  assert.ok(bad({ action: 'search', q: 'a', filters: { crops: ['a;drop table'] } }));
  assert.ok(bad({ action: 'search', q: 'a', filters: { crops: Array(11).fill('x') } }));
  assert.ok(!bad({ action: 'search', q: 'a', filters: { rootstocks: ['ВСЛ-2'], varieties: ["S1S4'"] }, limit: 50 }));
  assert.ok(!bad({ action: 'health' }));
});

test('normalizeQuery: NFKC, control chars, case-folded key', () => {
  const n = normalizeQuery('  Lapins\u0000 \n  ВСЛ-2 ');
  assert.equal(n.display, 'Lapins ВСЛ-2');
  assert.equal(n.key, 'lapins всл-2');
});

test('clientSubject: only the trusted header; IPv6 by /64; mapped IPv4', () => {
  assert.equal(clientSubject(hdr({ 'cf-connecting-ip': '203.0.113.7' })), 'v4:203.0.113.7');
  assert.equal(clientSubject(hdr({ 'x-forwarded-for': '203.0.113.7' })), null); // never read
  assert.equal(clientSubject(hdr({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })), 'v4:203.0.113.7');
  const a = clientSubject(hdr({ 'cf-connecting-ip': '2001:db8:1:2:aaaa:bbbb:cccc:dddd' }));
  const b = clientSubject(hdr({ 'cf-connecting-ip': '2001:DB8:1:2::1' }));
  assert.equal(a, 'v6:2001:db8:1:2');
  assert.equal(a, b);
  assert.notEqual(a, clientSubject(hdr({ 'cf-connecting-ip': '2001:db8:1:3::1' })));
  assert.equal(clientSubject(hdr({ 'cf-connecting-ip': '::ffff:203.0.113.7' })), 'v4:203.0.113.7');
  assert.equal(clientSubject(hdr({ 'cf-connecting-ip': '::1' })), 'v6:0:0:0:0');
  for (const badIp of ['', 'abc', '999.1.1.1', '1.2.3.4:80', 'fe80::1%eth0', '1:2:3', '2001:db8::1::2', 'x'.repeat(80)]) {
    assert.equal(clientSubject(hdr({ 'cf-connecting-ip': badIp })), null, badIp);
  }
});

test('hmacHex is deterministic, keyed and hex', async () => {
  const a = await hmacHex('s1', 'x');
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, await hmacHex('s1', 'x'));
  assert.notEqual(a, await hmacHex('s2', 'x'));
  assert.notEqual(a, await hmacHex('s1', 'y'));
});

test('normalizeVector: unit length, rejects wrong size and non-numbers', () => {
  const v = normalizeVector(Array(768).fill(2), 768);
  assert.ok(v);
  assert.ok(Math.abs(Math.sqrt(v.reduce((s, x) => s + x * x, 0)) - 1) < 1e-4);
  assert.equal(normalizeVector(Array(10).fill(1), 768), null);
  assert.equal(normalizeVector([...Array(767).fill(1), 'x'], 768), null);
  assert.equal(normalizeVector(Array(768).fill(0), 768), null);
});

// ------------------------------------------------------------------ handler

interface Calls { rpc: { name: string; args: Record<string, unknown> }[]; gemini: number; logs: Record<string, unknown>[] }
interface Plan { cached?: string | null; reserve?: string; take?: boolean[]; gemini?: number; geminiTimeout?: boolean }

const setup = (plan: Plan = {}) => {
  const calls: Calls = { rpc: [], gemini: 0, logs: [] };
  const takes = [...(plan.take ?? [])];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      calls.gemini++;
      if (plan.geminiTimeout) throw new Error('timeout');
      const status = plan.gemini ?? 200;
      if (status !== 200) return new Response('{}', { status });
      return ok({ embedding: { values: Array(768).fill(0.5) } });
    }
    const name = u.split('/rpc/')[1];
    const args = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.rpc.push({ name, args });
    switch (name) {
      case 'gate_take': return ok(takes.length ? takes.shift() : true);
      case 'gate_embedding_get': return ok(plan.cached ?? null);
      case 'gate_embedding_reserve': return ok(plan.reserve ?? 'ok');
      case 'search_documents': return ok([{ id: 1, source_doc_id: 'x' }]);
      case 'search_facets': return ok([{ facet: 'crop', value: 'sweet_cherry', label: 'x', n: 1 }]);
      default: return ok(null);
    }
  }) as typeof fetch;
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'sb_secret_test', hmacSecret: 'secret', geminiKey: 'g', extraOrigins: ['https://site.example'] },
    fetch: fakeFetch,
    log: (e) => calls.logs.push(e),
  });
  const post = (body: unknown, headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.7' }): Promise<Response> =>
    handler(new Request('https://p.supabase.co/functions/v1/search', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers }));
  return { calls, post, handler };
};
const names = (c: Calls): string[] => c.rpc.map((x) => x.name);

test('fresh query: one provider call, vector stored, results + facets, never an options argument', async () => {
  const t = setup();
  const res = await t.post({ action: 'search', q: 'Калій', filters: { crops: ['sweet_cherry'] }, options: { weights: { vector: 99 } } });
  assert.equal(res.status, 200);
  const b = (await res.json()) as { rows: unknown[]; facets: unknown[]; vectors: string; degraded: boolean };
  assert.equal(b.vectors, 'fresh');
  assert.equal(b.degraded, false);
  assert.equal(t.calls.gemini, 1);
  assert.ok(names(t.calls).includes('gate_embedding_store'));
  const s = t.calls.rpc.find((x) => x.name === 'search_documents')!;
  assert.deepEqual(Object.keys(s.args).sort(), ['filters', 'query_embedding', 'query_text', 'result_limit']);
  assert.equal((s.args.query_embedding as number[]).length, 768);
  assert.ok(!JSON.stringify(t.calls.rpc.map((x) => x.args)).includes('weights'));
  assert.ok(Array.isArray(b.facets));
});

test('cached query: no provider call, no budget spent', async () => {
  const t = setup({ cached: '[' + Array(768).fill(0.1).join(',') + ']' });
  const b = (await (await t.post({ action: 'search', q: 'калій' })).json()) as { vectors: string };
  assert.equal(b.vectors, 'cache');
  assert.equal(t.calls.gemini, 0);
  assert.ok(!names(t.calls).includes('gate_embedding_reserve'));
});

test('budget or per-user cap spent: FTS + trigram fallback flagged, provider untouched', async () => {
  for (const reserve of ['budget', 'user_cap', 'minute_cap', 'breaker']) {
    const t = setup({ reserve });
    const res = await t.post({ action: 'search', q: 'калій' });
    const b = (await res.json()) as { degraded: boolean; vectors: string; rows: unknown[] };
    assert.equal(res.status, 200, reserve);
    assert.equal(b.degraded, true, reserve);
    assert.equal(b.vectors, 'none', reserve);
    assert.equal(b.rows.length, 1, reserve);
    assert.equal(t.calls.gemini, 0, reserve);
    assert.equal(t.calls.rpc.find((x) => x.name === 'search_documents')!.args.query_embedding, null, reserve);
  }
});

test('provider 429 trips the breaker and degrades; provider timeout releases the reservation', async () => {
  const a = setup({ gemini: 429 });
  const ba = (await (await a.post({ action: 'search', q: 'калій' })).json()) as { degraded: boolean };
  assert.equal(ba.degraded, true);
  assert.ok(names(a.calls).includes('gate_embedding_breaker_trip'));
  assert.ok(!names(a.calls).includes('gate_embedding_release'));
  const t = setup({ geminiTimeout: true });
  const bt = (await (await t.post({ action: 'search', q: 'калій' })).json()) as { degraded: boolean };
  assert.equal(bt.degraded, true);
  assert.ok(names(t.calls).includes('gate_embedding_release'));
  assert.ok(!names(t.calls).includes('gate_embedding_breaker_trip'));
});

test('rate limit: 429 with Retry-After, no search executed', async () => {
  const t = setup({ take: [false] });
  const res = await t.post({ action: 'search', q: 'калій' });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '60');
  assert.ok(!names(t.calls).includes('search_documents'));
});

test('unknown address: shared strict subject; address and query never reach logs or the database', async () => {
  const t = setup();
  await t.post({ action: 'search', q: 'секретний запит' }, {});
  const take = t.calls.rpc.find((x) => x.name === 'gate_take')!;
  assert.equal(take.args.p_subject, 'no-ip');
  assert.equal(take.args.p_limit, gateConfig.rateLimit.noIp.perMinute);

  const t2 = setup();
  await t2.post({ action: 'search', q: 'секретний запит' }, { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.9' });
  const dump = JSON.stringify([t2.calls.rpc.filter((x) => x.name !== 'search_documents' && x.name !== 'search_facets'), t2.calls.logs]);
  assert.ok(!dump.includes('203.0.113.7'));
  assert.ok(!dump.includes('198.51.100.9'));
  assert.ok(!dump.includes('секретний'));
  const hash = (t2.calls.rpc.find((x) => x.name === 'gate_embedding_get')!.args.p_hash as string);
  assert.match(hash, /^[0-9a-f]{64}$/);
});

test('transport rules: origin, method, size, JSON, health, preflight', async () => {
  const t = setup();
  assert.equal((await t.post({ action: 'search', q: 'a' }, { 'cf-connecting-ip': '1.2.3.4', origin: 'https://evil.example' })).status, 403);
  const okOrigin = await t.post({ action: 'search', q: 'a' }, { 'cf-connecting-ip': '1.2.3.4', origin: 'http://localhost:4200' });
  assert.equal(okOrigin.headers.get('access-control-allow-origin'), 'http://localhost:4200');
  const extra = await t.post({ action: 'search', q: 'a' }, { 'cf-connecting-ip': '1.2.3.4', origin: 'https://site.example' });
  assert.equal(extra.status, 200);
  assert.equal((await t.post('{not json')).status, 400);
  assert.equal((await t.post({ action: 'search', q: 'a'.repeat(5000) })).status, 413);
  assert.equal((await t.handler(new Request('https://x/y', { method: 'GET' }))).status, 405);
  const pre = await t.handler(new Request('https://x/y', { method: 'OPTIONS', headers: { origin: 'http://localhost:4200' } }));
  assert.equal(pre.status, 204);
  const h = await t.post({ action: 'health' });
  assert.deepEqual(await h.json(), { ok: true });
});

test('backend failure: generic 503, no details', async () => {
  const handler = createHandler({
    env: { supabaseUrl: 'https://p.supabase.co', serviceKey: 'k', hmacSecret: 's', geminiKey: 'g', extraOrigins: [] },
    fetch: (async () => new Response('boom: relation "x" does not exist', { status: 500 })) as typeof fetch,
    log: () => {},
  });
  const res = await handler(new Request('https://x/y', { method: 'POST', body: JSON.stringify({ action: 'search', q: 'a' }), headers: { 'cf-connecting-ip': '1.2.3.4' } }));
  assert.equal(res.status, 503);
  assert.equal(await res.text(), JSON.stringify({ error: 'unavailable' }));
});
