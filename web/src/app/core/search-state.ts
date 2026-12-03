import { FACET_PARAMS, FacetKey, SearchState } from './search.model';

export const FACET_ORDER: FacetKey[] = [
  'source',
  'crop',
  'doc_type',
  'category',
  'variety',
  'rootstock',
];

const MAX_QUERY = 500;
const MAX_VALUES = 20;

/** A filter value from the URL: 1-80 characters, no control characters, no markup-significant characters. */
export const isValidValue = (v: string): boolean => {
  if (v.length < 1 || v.length > 80) return false;
  for (const ch of v) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || ch === '<' || ch === '>' || ch === '"') return false;
  }
  return true;
};

/** The whole search state lives in the URL (English keys and slugs). Anything invalid is ignored. */
export const parseSearchState = (get: (name: string) => string | null): SearchState => {
  const filters: SearchState['filters'] = {};
  for (const key of FACET_ORDER) {
    const raw = get(FACET_PARAMS[key].param);
    if (!raw) continue;
    const vals = raw
      .split(',')
      .map((s) => s.trim())
      .filter(isValidValue)
      .slice(0, MAX_VALUES);
    if (vals.length) filters[key] = vals;
  }
  return { q: (get('q') ?? '').trim().slice(0, MAX_QUERY), filters };
};

/** Query parameters for the router; `null` removes a parameter from the URL. */
export const toQueryParams = (s: SearchState): Record<string, string | null> => {
  const params: Record<string, string | null> = { q: s.q || null };
  for (const key of FACET_ORDER) {
    const v = s.filters[key];
    params[FACET_PARAMS[key].param] = v?.length ? v.join(',') : null;
  }
  return params;
};
