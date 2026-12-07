// What one question may be answered from: the hybrid search (the same function and the same visibility as the site's
// search), the neighbouring fragments of the same videos, published disputes and entity hints. No LLM here.
// Every database argument is built on the server; nothing of the client's JSON travels further than the question text.
import { aiConfig } from '../_shared/ai.config.ts';
import { Unavailable, type serviceRpc, type serviceSelect } from '../_shared/edge.ts';
import { gateConfig } from '../_shared/gate.config.ts';
import { normalizeQuery } from '../_shared/gate.ts';
import { queryVector, type QueryVector, type VectorDeps } from '../_shared/query-vector.ts';
import type { SourceRef } from '../_shared/ui-catalog/schemas.ts';
import { findEntities, type EntityHint, type SynonymRow } from './entities.ts';
import { toSourceRef } from './sources.ts';

/** A record the model may read (PR 11). The text fields are scrubbed material; they never leave the server. */
export interface ContextDoc {
  id: number;
  source_id: string;
  source_name: string;
  doc_type: string;
  question: string | null;
  key_facts: string | null;
  text_clean: string;
  language: string;
  url: string | null;
  media_title: string | null;
  timestamp_start: number | null;
  timestamp_end: number | null;
  date: string | null;
  date_approx: boolean;
  speaker_roles: string[];
  crops: string[];
  content_hash: string;
  /** null = found by the search; else the found records this fragment surrounds. */
  neighbor_of: number[] | null;
}

export interface Dispute {
  id: number;
  topic: string;
  crop: string | null;
  status: 'open' | 'resolved' | 'conditional';
  versions: unknown;
  document_ids: number[];
  /** The line of a settled dispute and the visible records that carry it (they may not be among the found ones). */
  resolution?: string | null;
  caption?: string | null;
  /** Expressions (all must match) a claim needs to be about a settled dispute. */
  topic_match?: string[] | null;
  resolution_documents?: Omit<ContextDoc, 'neighbor_of'>[];
}

/**
 * One block of model context: a record and the ids of all records with identical text (same content_hash). The text is
 * given once, and a claim resting on it cites all of them.
 */
export interface ContextEntry {
  doc: ContextDoc;
  source_ids: number[];
  /** SourceRef of each of `source_ids`, same order. */
  refs: SourceRef[];
}

export interface Retrieval {
  /** Found records first, in search rank order, then the neighbouring fragments. Only citable records. */
  context: ContextEntry[];
  disputes: Dispute[];
  /** The vocabulary rows, to check the names the model writes. */
  synonyms: SynonymRow[];
  hints: EntityHint[];
  vectors: QueryVector['vectors'];
}

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

const readContext = (reply: unknown): { documents: ContextDoc[]; disputes: Dispute[] } => {
  const r = (typeof reply === 'object' && reply !== null ? reply : {}) as { documents?: unknown; disputes?: unknown };
  if (!Array.isArray(r.documents) || !Array.isArray(r.disputes)) throw new Unavailable();
  return { documents: r.documents as ContextDoc[], disputes: r.disputes as Dispute[] };
};

/** Orders the records (search rank, then neighbours by the rank of what they surround) and merges identical texts. */
export const buildContext = (ranked: readonly number[], documents: readonly ContextDoc[]): ContextEntry[] => {
  const rank = new Map(ranked.map((id, i) => [id, i]));
  const rankOf = (id: number): number => rank.get(id) ?? ranked.length;
  const place = (d: ContextDoc): number => (d.neighbor_of === null ? rankOf(d.id) : ranked.length + 1 + Math.min(...d.neighbor_of.map(rankOf)));
  const ordered = [...documents].sort((a, b) => place(a) - place(b) || a.id - b.id);

  const byHash = new Map<string, ContextEntry>();
  for (const doc of ordered) {
    const ref = toSourceRef(doc);
    if (!ref) continue;
    const same = byHash.get(doc.content_hash);
    if (same) {
      same.source_ids.push(doc.id);
      same.refs.push(ref);
    } else byHash.set(doc.content_hash, { doc, source_ids: [doc.id], refs: [ref] });
  }
  return [...byHash.values()];
};

/** Provider keys of `ask`; the Groq key is unused while Groq is not enabled (ai.config.ts). */
export interface AskDeps extends VectorDeps {
  env: VectorDeps['env'] & { groqKey: string };
  /** The pause before a provider retry; tests pass a fast one. Default: a real timer. */
  sleep?: (ms: number) => Promise<void>;
}

export const retrieve = async (
  deps: VectorDeps,
  rpc: ReturnType<typeof serviceRpc>,
  select: ReturnType<typeof serviceSelect>,
  question: string,
): Promise<Retrieval> => {
  const cfg = aiConfig.ask.retrieval;
  const budget = gateConfig.embedding.budget;
  const norm = normalizeQuery(question);

  const [vector, synonyms] = await Promise.all([
    queryVector(deps, rpc, norm, {
      reserve: () =>
        rpc('ask_embedding_reserve', {
          p_minute_limit: budget.askPerMinute,
          p_ask_day_limit: budget.askReserved,
          p_total_day_limit: budget.dailyTotal,
        }),
      release: () => rpc('ask_embedding_release', {}),
    }),
    // hints are optional: a failure costs the model a hint, not the user an answer
    select(`synonyms?select=entity_type,canonical,variants&order=id&limit=${cfg.maxSynonymRows}`).catch(() => []),
  ]);
  const vocabulary = Array.isArray(synonyms) ? (synonyms as SynonymRow[]) : [];
  const hints = findEntities(norm.display, vocabulary, cfg.maxHints);
  const base = { hints, synonyms: vocabulary, vectors: vector.vectors };

  const rows = await rpc('search_documents', {
    query_text: norm.display,
    query_embedding: vector.vec,
    filters: { exclude_low_info: true },
    result_limit: cfg.topK,
  });
  if (!Array.isArray(rows)) throw new Unavailable();
  const ranked = rows.map((r) => (r as { id?: unknown } | null)?.id).filter(isId).slice(0, cfg.topK);
  if (ranked.length === 0) return { ...base, context: [], disputes: [] };

  const found = readContext(await rpc('ask_context', { p_ids: ranked, p_neighbors: cfg.neighbors }));
  return { ...base, context: buildContext(ranked, found.documents), disputes: found.disputes };
};
