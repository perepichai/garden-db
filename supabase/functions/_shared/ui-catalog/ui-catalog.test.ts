// Unit tests for the UI block catalog (run with: npm run test:functions). Pure: no network, no Deno.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogConfig } from './catalog.config.ts';
import { fixtures } from './fixtures.ts';
import { VIEWS, askResponseSchema, modelOutputJsonSchema, modelOutputSchema } from './schemas.ts';
import { normalizeAnswer, parseAskResponse } from './validate.ts';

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
  const n = normalizeAnswer(
    { claims: [claim('a', [1]), claim('b', [2])], blocks: [answer('a'), { view: 'value_list', props: { items: [] } }, answer('b')] },
    allowed,
    'model',
  );
  assert.equal(n.status, 'ok');
  assert.deepEqual(n.blocks, [answer('a'), answer('b')]);
});

test('unknown view: answer if it carries claim ids, else dropped', () => {
  const n = normalizeAnswer(
    {
      claims: [claim('a', [1])],
      blocks: [{ view: 'timeline', props: { claim_ids: ['a'], steps: [1] } }, { view: 'html', props: { html: '<b>' } }],
    },
    allowed,
    'model',
  );
  assert.deepEqual(n.blocks, [answer('a')]);
});

test('source ids outside the query set are removed; claims left without sources and empty blocks are dropped', () => {
  const n = normalizeAnswer(
    { claims: [claim('a', [1, 99]), claim('b', [99])], blocks: [answer('a', 'b', 'zz'), answer('b')] },
    allowed,
    'model',
  );
  assert.deepEqual(n.claims, [claim('a', [1])]);
  assert.deepEqual(n.blocks, [answer('a')]);
});

test('invalid and duplicate claims are dropped; unreferenced claims are dropped', () => {
  const n = normalizeAnswer(
    {
      claims: [claim('a', [1]), { ...claim('a', [2]), text: 'dup' }, { id: 'bad id!', text: 'x', source_ids: [1] }, claim('c', [3])],
      blocks: [answer('a')],
    },
    allowed,
    'model',
  );
  assert.deepEqual(n.claims, [claim('a', [1])]);
});

test('zero blocks left -> a single not_found; not_found is dropped next to real blocks', () => {
  const none = normalizeAnswer({ claims: [], blocks: [answer('x')] }, allowed, 'model');
  assert.deepEqual(none, { status: 'not_found', claims: [], blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }] });
  const oos = normalizeAnswer({ claims: 'junk', blocks: [{ view: 'not_found', props: { reason: 'out_of_scope' } }] }, allowed, 'model');
  assert.deepEqual(oos.blocks, [{ view: 'not_found', props: { reason: 'out_of_scope' } }]);
  const mixed = normalizeAnswer(
    { claims: [claim('a', [1])], blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }, answer('a')] },
    allowed,
    'model',
  );
  assert.deepEqual(mixed.blocks, [answer('a')]);
  assert.equal(normalizeAnswer({ claims: null, blocks: null }, allowed, 'model').status, 'not_found');
});

test('at most maxBlocks blocks', () => {
  const blocks = Array.from({ length: catalogConfig.maxBlocks + 2 }, () => answer('a'));
  assert.equal(normalizeAnswer({ claims: [claim('a', [1])], blocks }, allowed, 'model').blocks.length, catalogConfig.maxBlocks);
});

test('attribute status rules: not_found <=> 0 claims; conditional needs a qualifier', () => {
  const n = normalizeAnswer(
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
    'model',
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
  const n = normalizeAnswer(
    {
      claims: [claim('a', [1])],
      blocks: [
        { view: 'variety_card', props: { crop: 'sweet_cherry', variety: 'V', attributes: [{ key: 'k', status: 'confirmed', claim_ids: ['x'] }] } },
        { view: 'value_list', props: { label: 'L', items: [{ value: 'v', claim_ids: ['x'] }] } },
        { view: 'disputes', props: { topic: 'T', positions: [{ claim_ids: ['a'] }, { claim_ids: ['x'] }] } },
      ],
    },
    allowed,
    'model',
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
  assert.equal(normalizeAnswer({ claims: [claim('a', [1])], blocks: [card] }, allowed, 'model').status, 'ok');
  assert.equal(normalizeAnswer({ claims: [claim('a', [1])], blocks: [card] }, allowed, 'response').status, 'not_found');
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
