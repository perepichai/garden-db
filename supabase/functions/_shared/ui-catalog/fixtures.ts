// PLACEHOLDER `ask` responses for UI development and tests (FixtureAnswerSource, unit tests). Deliberately NOT real
// content: no agronomic facts, no real varieties, no real sources, example.org links. One fixture per status and per
// block view. Every fixture must pass askResponseSchema and survive parseAskResponse unchanged (tested).
// Never shipped to users: web/scripts/check-bundle.mjs fails the production build check if «Заглушка» or
// example.org/media/ appear in the bundle, so keep these markers here and out of app code.
import type { AskResponse, Quota, SourceRef } from './schemas.ts';

const quota: Quota = {
  user_remaining: 17,
  user_limit: 20,
  global_exhausted: false,
  resets_at: '2026-12-05T00:00:00Z',
};

const src = (id: number, over: Partial<SourceRef> = {}): SourceRef => ({
  id,
  source_name: 'Тестове джерело',
  doc_type: 'transcript',
  url: `https://example.org/media/${id}?t=754`,
  date: '03.2024',
  date_approx: true,
  media_title: `Тестове відео ${id}`,
  time: '12:34',
  summary: `Заглушка: короткий підсумок запису ${id}.`,
  ...over,
});

const sources: SourceRef[] = [
  src(101),
  src(102, { doc_type: 'answer', time: null, media_title: 'Тестове відео 101' }),
  src(103, { date: null, date_approx: false, summary: null }), // no summary: a valid state (empty key_facts)
];

const claim = (id: string, source_ids: number[], qualifier?: string) => ({
  id,
  text: `Заглушка твердження ${id}.`,
  source_ids,
  ...(qualifier ? { qualifier } : {}),
});

export const fixtures = {
  answer: {
    status: 'ok',
    claims: [claim('c1', [101]), claim('c2', [101, 102])],
    blocks: [{ view: 'answer', props: { claim_ids: ['c1', 'c2'] } }],
    sources: sources.slice(0, 2),
    quota,
  },
  timing: {
    status: 'ok',
    claims: [claim('c1', [103])],
    blocks: [{ view: 'answer', props: { claim_ids: ['c1'], emphasis: 'timing' } }],
    sources: [sources[2]],
    quota,
  },
  variety_card: {
    status: 'ok',
    claims: [claim('c1', [101]), claim('c2', [102], 'умова-заглушка'), claim('c3', [101]), claim('c4', [103])],
    blocks: [
      {
        view: 'variety_card',
        props: {
          crop: 'sweet_cherry',
          variety: 'Сорт А',
          attributes: [
            { key: 'ripening', label: 'Строк дозрівання', status: 'confirmed', claim_ids: ['c1'] },
            { key: 'pollinators', label: 'Запилювачі', status: 'conditional', claim_ids: ['c2'] },
            { key: 'cracking', label: 'Розтріскування', status: 'disputed', claim_ids: ['c3', 'c4'] },
            { key: 'fruit', label: 'Плід', status: 'not_found', claim_ids: [] },
            { key: 's_alleles', label: 'S-алелі', status: 'not_found', claim_ids: [] },
          ],
        },
      },
    ],
    sources,
    quota,
  },
  comparison: {
    status: 'ok',
    claims: [claim('c1', [101]), claim('c2', [102]), claim('c3', [103])],
    blocks: [
      {
        view: 'comparison',
        props: {
          crop: 'sweet_cherry',
          subjects: ['Сорт А', 'Сорт Б'],
          context: ['Підщепа-заглушка'],
          rows: [
            {
              key: 'ripening',
              label: 'Строк дозрівання',
              cells: [
                { subject: 'Сорт А', status: 'confirmed', claim_ids: ['c1'] },
                { subject: 'Сорт Б', status: 'confirmed', claim_ids: ['c2'] },
              ],
            },
            {
              label: 'Вільний рядок',
              cells: [
                { subject: 'Сорт А', status: 'confirmed', claim_ids: ['c3'] },
                { subject: 'Сорт Б', status: 'not_found', claim_ids: [] },
              ],
            },
          ],
        },
      },
    ],
    sources,
    quota,
  },
  value_list: {
    status: 'ok',
    claims: [claim('c1', [101]), claim('c2', [102])],
    blocks: [
      {
        view: 'value_list',
        props: {
          label: 'Запилювачі',
          items: [
            { value: 'Сорт Б', claim_ids: ['c1'] },
            { value: 'Сорт В', claim_ids: ['c2'], status: 'confirmed' },
          ],
        },
      },
    ],
    sources: sources.slice(0, 2),
    quota,
  },
  disputes: {
    status: 'ok',
    claims: [claim('c1', [101]), claim('c2', [102]), claim('c3', [103])],
    blocks: [
      { view: 'answer', props: { claim_ids: ['c1'] } },
      {
        view: 'disputes',
        props: { dispute_ids: [1], topic: 'Тема-заглушка', positions: [{ claim_ids: ['c2'] }, { claim_ids: ['c3'] }] },
      },
    ],
    sources,
    quota,
  },
  not_found: {
    status: 'not_found',
    claims: [],
    blocks: [{ view: 'not_found', props: { reason: 'out_of_scope' } }],
    sources: [],
    quota,
  },
  user_limit_reached: {
    status: 'user_limit_reached',
    claims: [],
    blocks: [],
    sources: [],
    quota: { ...quota, user_remaining: 0 },
  },
  global_limit_reached: {
    status: 'global_limit_reached',
    claims: [],
    blocks: [],
    sources: [],
    quota: { ...quota, global_exhausted: true },
  },
  ai_unavailable: { status: 'ai_unavailable', claims: [], blocks: [], sources: [], quota },
} satisfies Record<string, AskResponse>;

export type FixtureName = keyof typeof fixtures;
