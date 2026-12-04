// Unit tests for the UI block catalog (run with: npm run test:functions). Pure: no network, no Deno.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gateConfig } from '../gate.config.ts';
import { catalogConfig } from './catalog.config.ts';
import { fixtures } from './fixtures.ts';
import { type AskResponse, VIEWS, askResponseSchema, modelOutputJsonSchema, modelOutputSchema, quotaSchema, sourceRefSchema } from './schemas.ts';
import { normalizeModelOutput, normalizeResponse, parseAskResponse, summaryText, truncateSummary } from './validate.ts';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const claim = (id: string, source_ids: number[], qualifier?: string) => ({
  id,
  text: `t ${id}`,
  source_ids,
  ...(qualifier ? { qualifier } : {}),
});
const answer = (...claim_ids: string[]) => ({ view: 'answer', props: { claim_ids } });
const allowed = new Set([1, 2, 3]);

test('every fixture is a valid response and survives the client parser unchanged', () => {
  for (const [name, f] of Object.entries(fixtures)) {
    const p = askResponseSchema.safeParse(f);
    assert.ok(p.success, `${name}: ${p.success ? '' : JSON.stringify(p.error.issues)}`);
    assert.deepEqual(parseAskResponse(clone(f)), f, name);
  }
});

test('fixtures cover every view and every status', () => {
  const all = Object.values(fixtures);
  for (const v of VIEWS) assert.ok(all.some((f) => f.blocks.some((b) => b.view === v)), v);
  for (const s of ['ok', 'not_found', 'user_limit_reached', 'global_limit_reached', 'ai_unavailable']) {
    assert.ok(all.some((f) => f.status === s), s);
  }
});

test('a block failing its schema is dropped, the others stay', () => {
  const n = normalizeModelOutput(
    { claims: [claim('a', [1]), claim('b', [2])], blocks: [answer('a'), { view: 'value_list', props: { items: [] } }, answer('b')] },
    allowed,
  );
  assert.equal(n.status, 'ok');
  assert.deepEqual(n.blocks, [answer('a'), answer('b')]);
});

test('unknown view: answer if it carries claim ids, else dropped', () => {
  const n = normalizeModelOutput(
    {
      claims: [claim('a', [1])],
      blocks: [{ view: 'timeline', props: { claim_ids: ['a'], steps: [1] } }, { view: 'html', props: { html: '<b>' } }],
    },
    allowed,
  );
  assert.deepEqual(n.blocks, [answer('a')]);
});

test('source ids outside the query set are removed; claims left without sources and empty blocks are dropped', () => {
  const n = normalizeModelOutput(
    { claims: [claim('a', [1, 99]), claim('b', [99])], blocks: [answer('a', 'b', 'zz'), answer('b')] },
    allowed,
  );
  assert.deepEqual(n.claims, [claim('a', [1])]);
  assert.deepEqual(n.blocks, [answer('a')]);
});

test('invalid and duplicate claims are dropped; unreferenced claims are dropped', () => {
  const n = normalizeModelOutput(
    {
      claims: [claim('a', [1]), { ...claim('a', [2]), text: 'dup' }, { id: 'bad id!', text: 'x', source_ids: [1] }, claim('c', [3])],
      blocks: [answer('a')],
    },
    allowed,
  );
  assert.deepEqual(n.claims, [claim('a', [1])]);
});

test('zero blocks left -> a single not_found; not_found is dropped next to real blocks', () => {
  const none = normalizeModelOutput({ claims: [], blocks: [answer('x')] }, allowed);
  assert.deepEqual(none, { status: 'not_found', claims: [], blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }] });
  const oos = normalizeModelOutput({ claims: 'junk', blocks: [{ view: 'not_found', props: { reason: 'out_of_scope' } }] }, allowed);
  assert.deepEqual(oos.blocks, [{ view: 'not_found', props: { reason: 'out_of_scope' } }]);
  const mixed = normalizeModelOutput(
    { claims: [claim('a', [1])], blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }, answer('a')] },
    allowed,
  );
  assert.deepEqual(mixed.blocks, [answer('a')]);
  assert.equal(normalizeModelOutput({ claims: null, blocks: null }, allowed).status, 'not_found');
});

test('at most maxBlocks blocks', () => {
  const blocks = Array.from({ length: catalogConfig.maxBlocks + 2 }, () => answer('a'));
  assert.equal(normalizeModelOutput({ claims: [claim('a', [1])], blocks }, allowed).blocks.length, catalogConfig.maxBlocks);
});

test('attribute status rules: not_found <=> 0 claims; conditional needs a qualifier', () => {
  const n = normalizeModelOutput(
    {
      claims: [claim('a', [1]), claim('q', [2], 'на підщепі X')],
      blocks: [
        {
          view: 'variety_card',
          props: {
            crop: 'sweet_cherry',
            variety: 'V',
            attributes: [
              { key: 'k1', status: 'not_found', claim_ids: ['a'] },
              { key: 'k2', status: 'confirmed', claim_ids: ['gone'] },
              { key: 'k3', status: 'conditional', claim_ids: ['a'] },
              { key: 'k4', status: 'conditional', claim_ids: ['q'] },
            ],
          },
        },
      ],
    },
    allowed,
  );
  const b = n.blocks[0];
  assert.equal(b?.view, 'variety_card');
  if (b?.view === 'variety_card') {
    assert.deepEqual(
      b.props.attributes.map((a) => a.status),
      ['confirmed', 'not_found', 'confirmed', 'conditional'],
    );
  }
});

test('blocks left empty after pruning are dropped (card, list, disputes)', () => {
  const n = normalizeModelOutput(
    {
      claims: [claim('a', [1])],
      blocks: [
        { view: 'variety_card', props: { crop: 'sweet_cherry', variety: 'V', attributes: [{ key: 'k', status: 'confirmed', claim_ids: ['x'] }] } },
        { view: 'value_list', props: { label: 'L', items: [{ value: 'v', claim_ids: ['x'] }] } },
        { view: 'disputes', props: { topic: 'T', positions: [{ claim_ids: ['a'] }, { claim_ids: ['x'] }] } },
      ],
    },
    allowed,
  );
  assert.equal(n.status, 'not_found');
});

test('comparison: a row needs key or label; cells must name listed subjects', () => {
  const cmp = (rows: unknown, subjects = ['A', 'B']) =>
    modelOutputSchema.safeParse({ claims: [claim('a', [1])], blocks: [{ view: 'comparison', props: { crop: 'x', subjects, rows } }] }).success;
  const cells = [{ subject: 'A', status: 'confirmed', claim_ids: ['a'] }];
  assert.ok(cmp([{ key: 'ripening', cells }]));
  assert.ok(cmp([{ label: 'Вільний рядок', cells }]));
  assert.ok(!cmp([{ cells }]));
  assert.ok(!cmp([{ key: 'k', cells: [{ subject: 'C', status: 'confirmed', claim_ids: ['a'] }] }]));
  assert.ok(!cmp([{ key: 'k', cells }], ['A']));
  assert.ok(!cmp([{ key: 'k', cells }], ['A', 'A']));
});

test('response mode requires server-filled labels; model mode does not', () => {
  const card = { view: 'variety_card', props: { crop: 'sweet_cherry', variety: 'V', attributes: [{ key: 'k', status: 'confirmed', claim_ids: ['a'] }] } };
  assert.equal(normalizeModelOutput({ claims: [claim('a', [1])], blocks: [card] }, allowed).status, 'ok');
  assert.equal(normalizeResponse({ claims: [claim('a', [1])], blocks: [card] }, allowed).status, 'not_found');
});

test('parseAskResponse: bad envelope -> null; limit statuses carry no answer; non-https sources are dropped', () => {
  assert.equal(parseAskResponse(null), null);
  assert.equal(parseAskResponse({ ...fixtures.answer, status: 'weird' }), null);
  assert.equal(parseAskResponse({ ...fixtures.answer, quota: { user_remaining: -1 } }), null);
  const limited = parseAskResponse({ ...clone(fixtures.answer), status: 'user_limit_reached' });
  assert.deepEqual(limited, { status: 'user_limit_reached', claims: [], blocks: [], sources: [], quota: fixtures.answer.quota });

  const f = clone(fixtures.answer);
  f.sources[1] = { ...f.sources[1]!, url: 'javascript:alert(1)' };
  const p = parseAskResponse(f);
  assert.ok(p);
  assert.deepEqual(p.sources.map((s) => s.id), [101]);
  assert.deepEqual(p.claims.map((x) => [x.id, x.source_ids]), [['c1', [101]], ['c2', [101]]]);
});

test('askResponseSchema rejects inconsistent responses', () => {
  const bad = (r: unknown): boolean => !askResponseSchema.safeParse(r).success;
  assert.ok(bad({ ...fixtures.answer, blocks: [...fixtures.answer.blocks, { view: 'not_found', props: { reason: 'insufficient' } }] }));
  assert.ok(bad({ ...fixtures.answer, blocks: [answer('nope')] }));
  assert.ok(bad({ ...fixtures.answer, sources: fixtures.answer.sources.slice(0, 1) })); // c2 cites 102
  assert.ok(bad({ ...fixtures.user_limit_reached, claims: fixtures.answer.claims }));
  assert.ok(bad({ ...fixtures.not_found, claims: fixtures.answer.claims }));
  assert.ok(bad({ ...fixtures.answer, quota: { ...fixtures.answer.quota, resets_at: 'tomorrow' } }));
});

test('modelOutputJsonSchema: a JSON Schema for structured output', () => {
  const s = modelOutputJsonSchema();
  assert.equal(s['type'], 'object');
  assert.deepEqual(Object.keys(s['properties'] as object).sort(), ['blocks', 'claims']);
  assert.doesNotThrow(() => JSON.stringify(s));
});

test('zod is pinned to the same exact version in the root and web packages', () => {
  const read = (rel: string): Record<string, Record<string, string>> =>
    JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as Record<string, Record<string, string>>;
  const root = read('../../../../package.json')['dependencies']?.['zod'];
  const web = read('../../../../web/package.json')['dependencies']?.['zod'];
  assert.ok(root && /^\d+\.\d+\.\d+$/.test(root), `root zod must be an exact version, got ${root}`);
  assert.equal(web, root, 'web/package.json and package.json must pin the same zod version');
});

test('maxClaimsPerAnswer: applied after unreferenced claims are dropped', () => {
  const max = catalogConfig.maxClaimsPerAnswer;
  const noise = Array.from({ length: max }, (_, i) => claim(`n${i}`, [1])); // valid but referenced by no block
  const n = normalizeModelOutput({ claims: [...noise, claim('a', [1]), claim('b', [2])], blocks: [answer('a', 'b')] }, allowed);
  assert.equal(n.status, 'ok');
  assert.deepEqual(n.claims.map((x) => x.id), ['a', 'b']);
});

test('maxClaimsPerAnswer: at most that many referenced claims; blocks lose the rest', () => {
  const max = catalogConfig.maxClaimsPerAnswer;
  const n2 = 2; // claims per attribute
  const attrs = Math.ceil((max + 4) / n2); // references more claims than the cap, in ONE block
  assert.ok(attrs <= catalogConfig.maxAttributes);
  const ids = Array.from({ length: attrs * n2 }, (_, i) => `k${i}`);
  const card = {
    view: 'variety_card',
    props: {
      crop: 'sweet_cherry',
      variety: 'V',
      attributes: Array.from({ length: attrs }, (_, i) => ({ key: `a${i}`, status: 'confirmed', claim_ids: ids.slice(i * n2, (i + 1) * n2) })),
    },
  };
  const n = normalizeModelOutput({ claims: ids.map((id) => claim(id, [1])), blocks: [card] }, allowed);
  assert.deepEqual(n.claims.map((x) => x.id), ids.slice(0, max)); // the first `max` in claim order
  const b = n.blocks[0];
  assert.ok(b?.view === 'variety_card');
  assert.deepEqual(b.props.attributes.flatMap((a) => a.claim_ids), ids.slice(0, max)); // references follow the cap
  assert.equal(b.props.attributes.at(-1)?.status, 'not_found'); // the attribute that lost all its claims
});

test('client passes `disputed` through unchanged (the rule is server-side only)', () => {
  const f: AskResponse = clone(fixtures.variety_card);
  const card = f.blocks[0];
  assert.equal(card?.view, 'variety_card');
  if (card?.view !== 'variety_card') return;
  card.props.attributes = card.props.attributes.map((a) => (a.key === 'cracking' ? { ...a, claim_ids: ['c3'] } : a)); // 1 claim only
  const p = parseAskResponse(f);
  const out = p?.blocks[0];
  assert.ok(out?.view === 'variety_card');
  assert.equal(out.props.attributes.find((a) => a.key === 'cracking')?.status, 'disputed');
});

test('comparison: rows left without claims are removed, the rest kept; too many rows -> block dropped', () => {
  const f = clone(fixtures.comparison);
  const p = parseAskResponse({ ...f, claims: f.claims.filter((x) => x.id !== 'c3') }); // the free row loses its only claim
  const b = p?.blocks[0];
  assert.ok(b?.view === 'comparison');
  assert.deepEqual(b.props.rows.map((r) => r.label), ['Строк дозрівання']);

  const cmp = f.blocks[0];
  assert.ok(cmp?.view === 'comparison');
  const row = cmp.props.rows[0]!;
  const many = { ...f, blocks: [{ ...cmp, props: { ...cmp.props, rows: Array(catalogConfig.maxComparisonRows + 1).fill(row) } }] };
  assert.equal(parseAskResponse(many)?.status, 'not_found');
});

test('parseAskResponse recomputes the status: ok with nothing valid left -> not_found', () => {
  const p = parseAskResponse({ ...clone(fixtures.answer), claims: [] });
  assert.deepEqual(p, {
    status: 'not_found',
    claims: [],
    blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }],
    sources: [],
    quota: fixtures.answer.quota,
  });
});

test('summary: null or empty is a valid state; the source and the claims citing it are kept', () => {
  for (const summary of [null, '']) {
    const f = clone(fixtures.answer);
    f.sources[0] = { ...f.sources[0]!, summary };
    const p = parseAskResponse(f);
    assert.equal(p?.status, 'ok', String(summary));
    assert.deepEqual(p?.sources.map((s) => s.id), [101, 102]);
    assert.deepEqual(p?.claims.map((x) => [x.id, x.source_ids]), [['c1', [101]], ['c2', [101, 102]]]);
    assert.deepEqual(p?.blocks, fixtures.answer.blocks);
    assert.equal(summaryText(p!.sources[0]!), null); // the UI shows no «Коротко:» label
  }
  assert.equal(summaryText({ ...fixtures.answer.sources[0]!, summary: '   ' }), null);
  assert.equal(summaryText(fixtures.answer.sources[0]!), fixtures.answer.sources[0]!.summary);
});

test('summary: an over-long one is cut on the server, so the client keeps the source', () => {
  const f = clone(fixtures.answer);
  const long = 'слово '.repeat(200);
  f.sources[0] = { ...f.sources[0]!, summary: long };
  const dropped = parseAskResponse(f); // WITHOUT the server cut: source 101 and claim c1 are lost
  assert.deepEqual(dropped?.claims.map((x) => x.id), ['c2']);

  f.sources[0] = { ...f.sources[0]!, summary: truncateSummary(long) };
  const kept = parseAskResponse(f);
  assert.deepEqual(kept?.sources.map((s) => s.id), [101, 102]);
  assert.ok(kept?.sources[0]?.summary?.endsWith('…'));
});

// Expected values were produced by the SQL kf_prefix expression itself, on the live database (snippet_chars = 260):
//   case when length(kf) > 260 then regexp_replace(left(kf, 260), '\s\S*$', '') || '…' else kf end
test('truncateSummary is identical to the SQL kf_prefix (search results and «Звідки це» show the same «коротко»)', () => {
  assert.equal(catalogConfig.summaryChars, 260);
  const md5 = (s: string): string => createHash('md5').update(s, 'utf8').digest('hex');
  const cases: [string, string, number][] = [
    ['слово '.repeat(60), 'ed7855f65516296ed84baf4d75b024c3', 258],
    ['a'.repeat(260) + ' хвіст', '690c8cae21d74baf34a3a4dc0a7f3df8', 261], // a word ends exactly at the cut
    ['a'.repeat(259) + ' ' + 'b'.repeat(10), 'b498b900279f031f528d41ea980ed0b8', 260], // the cut lands right after a space
    ['я'.repeat(300), '412ad105b487a3cd880352463f561711', 261], // no whitespace: nothing stripped
    ['😀 '.repeat(150), 'e5c306b24eb0fed39c6c80592327a9d0', 260], // astral characters: counted as code points
    ['x'.repeat(260), 'a9c279980354afb717ecb974915f5735', 260], // exactly the limit: unchanged
    ['дуже коротко', '7fcaf4184031386713cda9bb4c67dff2', 12],
    ['одне два'.repeat(40) + '\tтри', '52c104292c32399dc5db443b019e3a80', 253], // a tab is whitespace too
  ];
  for (const [input, hash, len] of cases) {
    const out = truncateSummary(input)!;
    assert.equal(Array.from(out).length, len, input.slice(0, 12));
    assert.equal(md5(out), hash, input.slice(0, 12));
  }
  assert.equal(truncateSummary(null), null);
  assert.equal(truncateSummary(''), '');
});

test('truncateSummary: the UTF-16 cap of the client schema is respected for astral-only text', () => {
  const out = truncateSummary('😀'.repeat(300))!; // 260 code points would be 520 UTF-16 units
  assert.ok(out.length <= catalogConfig.maxSummaryChars, String(out.length));
  assert.ok(sourceRefSchema.safeParse({ ...fixtures.answer.sources[0], summary: out }).success);
  assert.equal(Array.from(out).at(-2), '😀'); // no broken surrogate pair
  assert.equal(truncateSummary('один два три', 5), 'один…');
});

test('maxClaimsPerAnswer: the second pass after the cut removes a whole block', () => {
  const max = catalogConfig.maxClaimsPerAnswer;
  const ids = Array.from({ length: max + 2 }, (_, i) => `k${i}`);
  const card = {
    view: 'variety_card',
    props: {
      crop: 'sweet_cherry',
      variety: 'V',
      attributes: Array.from({ length: max / 2 }, (_, i) => ({ key: `a${i}`, status: 'confirmed', claim_ids: ids.slice(i * 2, i * 2 + 2) })),
    },
  };
  // the card uses the first `max` claims; the answer block only the 2 claims past the cut
  const n = normalizeModelOutput({ claims: ids.map((id) => claim(id, [1])), blocks: [card, answer(...ids.slice(max))] }, allowed);
  assert.equal(n.status, 'ok');
  assert.deepEqual(n.blocks.map((b) => b.view), ['variety_card']);
  assert.deepEqual(n.claims.map((x) => x.id), ids.slice(0, max));
});

test('quota: user_remaining <= user_limit', () => {
  const q = fixtures.answer.quota;
  assert.ok(quotaSchema.safeParse(q).success);
  assert.ok(quotaSchema.safeParse({ ...q, user_remaining: q.user_limit }).success);
  assert.ok(!quotaSchema.safeParse({ ...q, user_remaining: q.user_limit + 1 }).success);
  assert.equal(parseAskResponse({ ...fixtures.answer, quota: { ...q, user_remaining: 21, user_limit: 20 } }), null);
});

test('SourceRef.time: minutes and seconds 00–59, hours 0–23', () => {
  const ok = (time: string): boolean => sourceRefSchema.safeParse({ ...fixtures.answer.sources[0], time }).success;
  for (const t of ['0:00', '00:00', '9:05', '12:34', '59:59', '1:02:03', '23:59:59']) assert.ok(ok(t), t);
  for (const t of ['60:00', '12:60', '24:00:00', '1:60:00', '1:02:60', '123:00', '1:2', 'ab:cd', '']) assert.ok(!ok(t), t);
});

test('the question limit of the web app equals the search gate limit', () => {
  assert.equal(catalogConfig.maxQuestionChars, gateConfig.request.maxQueryChars);
});
