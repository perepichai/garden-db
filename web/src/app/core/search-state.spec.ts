import { describe, expect, it } from 'vitest';
import { isValidValue, parseSearchState, toQueryParams } from './search-state';

const from = (o: Record<string, string>) => (name: string) => o[name] ?? null;

describe('parseSearchState', () => {
  it('reads the query and filters from URL parameters', () => {
    const s = parseSearchState(
      from({ q: '  кербовка ', crop: 'sweet_cherry,peach', type: 'answer' }),
    );
    expect(s.q).toBe('кербовка');
    expect(s.filters).toEqual({ crop: ['sweet_cherry', 'peach'], doc_type: ['answer'] });
  });

  it('caps the query at 500 characters and the values at 20', () => {
    const many = Array.from({ length: 30 }, (_, i) => `v${i}`).join(',');
    const s = parseSearchState(from({ q: 'x'.repeat(900), variety: many }));
    expect(s.q).toHaveLength(500);
    expect(s.filters.variety).toHaveLength(20);
  });

  it('ignores invalid values (markup, control characters, too long, empty)', () => {
    const s = parseSearchState(from({ crop: '<b>,ok,a"b,' + 'z'.repeat(81) + ',\u0001x,,' }));
    expect(s.filters.crop).toEqual(['ok']);
  });

  it('returns an empty state without parameters', () => {
    expect(parseSearchState(from({}))).toEqual({ q: '', filters: {} });
  });
});

describe('isValidValue', () => {
  it('accepts names with spaces and Cyrillic', () => {
    expect(isValidValue('Early Star')).toBe(true);
    expect(isValidValue('ВСЛ-2')).toBe(true);
  });
});

describe('toQueryParams', () => {
  it('round-trips and removes empty parameters with null', () => {
    const state = { q: 'калій', filters: { crop: ['peach'] } };
    const p = toQueryParams(state);
    expect(p['q']).toBe('калій');
    expect(p['crop']).toBe('peach');
    expect(p['type']).toBeNull();
    expect(parseSearchState((n) => p[n] ?? null)).toEqual(state);
  });

  it('drops q when empty', () => {
    expect(toQueryParams({ q: '', filters: {} })['q']).toBeNull();
  });
});
