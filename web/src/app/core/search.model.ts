export interface SearchRow {
  id: number;
  source_id: string;
  source_name: string;
  doc_type: string;
  url: string | null;
  media_youtube_id: string | null;
  media_title: string | null;
  timestamp_start: number | null;
  timestamp_end: number | null;
  doc_date: string | null;
  date_approx: boolean;
  crops: string[];
  categories: string[];
  varieties: string[];
  rootstocks: string[];
  low_info: boolean;
  /** The SUMMARY line (key_facts prefix, owner decision B1); '' when the document has no summary. */
  snippet: string;
  /** Always 'summary' since the B1 migration (20261203130000): excerpts of the original text are never public. */
  snippet_kind: 'summary';
}

/** The reply of the `search` Edge Function. `degraded` = the query vector was not used (full-text + trigram only). */
export interface SearchResponse {
  rows: SearchRow[];
  facets: FacetRow[];
  vectors: 'cache' | 'fresh' | 'none';
  degraded: boolean;
}

export interface FacetRow {
  facet: FacetKey;
  value: string;
  label: string;
  n: number;
}

export type FacetKey = 'source' | 'crop' | 'doc_type' | 'category' | 'variety' | 'rootstock';

export interface SourceRow {
  id: string;
  name: string;
  type: string;
  url: string | null;
  attribution_text: string | null;
  collected_at: string | null;
}

export interface CropRow {
  slug: string;
  label_uk: string;
}

/** Search state kept in the URL (English keys and slugs). */
export interface SearchState {
  q: string;
  filters: Partial<Record<FacetKey, string[]>>;
}

/** Facet key -> URL parameter -> RPC filter key. */
export const FACET_PARAMS: Record<FacetKey, { param: string; rpc: string; title: string }> = {
  source: { param: 'source', rpc: 'sources', title: 'Джерело' },
  crop: { param: 'crop', rpc: 'crops', title: 'Культура' },
  doc_type: { param: 'type', rpc: 'doc_types', title: 'Тип матеріалу' },
  category: { param: 'category', rpc: 'categories', title: 'Тема' },
  variety: { param: 'variety', rpc: 'varieties', title: 'Сорт' },
  rootstock: { param: 'rootstock', rpc: 'rootstocks', title: 'Підщепа' },
};
