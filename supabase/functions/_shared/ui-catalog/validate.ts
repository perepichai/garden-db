// "Drop, do not fail" validation shared by the server (`ask`, on the model's output) and the client (web/, on the `ask`
// response). Rules (CLAUDE.md «Agentic UI v1» → «Block catalog», «Attribute status»):
//   - a block failing its schema is dropped, the others stay; an unknown view becomes `answer` if it carries
//     `props.claim_ids`, else it is dropped;
//   - claims: invalid ones dropped; source ids outside THIS query's set removed; claims left without sources dropped;
//   - block references to missing claims are removed; blocks / items / rows / positions left empty are dropped, and
//     every pruned block is re-validated against its schema;
//   - attribute status: `not_found` ⇔ 0 valid claims; `conditional` needs a claim with a qualifier, else `confirmed`.
//     `disputed` is passed through unchanged here: it needs content hashes or a published dispute, so it is enforced
//     on the server only (PR 11);
//   - `not_found` is exclusive: dropped next to other blocks; zero blocks left → a single `not_found` block;
//   - at most maxBlocks blocks; claims no block references are dropped, THEN at most maxClaimsPerAnswer are kept (so
//     unreferenced claims never push out referenced ones).
//
// Free-text fields the model writes besides claims pass here on shape and length only; none of them may carry a fact
// without a claim. The server (ask/answer.ts) does the content checks:
//   - `variety_card.variety`, `value_list.items[].value`: the synonyms vocabulary or the cited sources;
//   - `comparison.subjects`, `comparison.context`, `disputes.topic`, `claims[].qualifier`: URLs/HTML stripped, length
//     capped, name_flag;
//   - `disputes.dispute_ids`: keep only PUBLISHED disputes visible to anon.
import { catalogConfig as c } from './catalog.config.ts';
import {
  type AskResponse,
  type AskStatus,
  type Block,
  type Claim,
  type Clarification,
  type ModelBlock,
  type SourceRef,
  ATTRIBUTE_STATUSES,
  VIEWS,
  askResponseSchema,
  blockClaimIds,
  blockSchema,
  claimSchema,
  clarificationSchema,
  modelBlockSchema,
  modelBlockSchemas,
  quotaSchema,
  responseBlockSchemas,
  sourceRefSchema,
} from './schemas.ts';
import * as z from 'zod';

type Mode = 'model' | 'response';
type AnyBlock = Block | ModelBlock;
type Status = (typeof ATTRIBUTE_STATUSES)[number];
type NotFoundReason = 'out_of_scope' | 'insufficient';

export interface NormalizedAnswer<B> {
  status: 'ok' | 'not_found';
  claims: Claim[];
  blocks: B[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Valid, unique claims in input order. Input is bounded (4x the answer cap) only to limit work on junk. */
const parseClaims = (raw: unknown, allowedSourceIds: ReadonlySet<number>): Claim[] => {
  const out = new Map<string, Claim>();
  for (const item of asArray(raw).slice(0, c.maxClaimsPerAnswer * 4)) {
    const p = claimSchema.safeParse(item);
    if (!p.success || out.has(p.data.id)) continue;
    const source_ids = [...new Set(p.data.source_ids.filter((id) => allowedSourceIds.has(id)))];
    if (source_ids.length > 0) out.set(p.data.id, { ...p.data, source_ids });
  }
  return [...out.values()];
};

const parseBlock = (raw: unknown, mode: Mode): AnyBlock | null => {
  if (!isObject(raw)) return null;
  const schemas = mode === 'model' ? modelBlockSchemas : responseBlockSchemas;
  const view = raw['view'];
  if (typeof view === 'string' && (VIEWS as readonly string[]).includes(view)) {
    const p = schemas[view as keyof typeof schemas].safeParse(raw);
    return p.success ? (p.data as AnyBlock) : null;
  }
  const props = raw['props'];
  if (!isObject(props)) return null;
  const p = schemas.answer.safeParse({ view: 'answer', props: { claim_ids: props['claim_ids'] } });
  return p.success ? p.data : null;
};

/** Removes references to missing claims, re-derives statuses, drops what is left empty. Re-validated by the caller. */
const pruneBlock = (b: AnyBlock, claims: ReadonlyMap<string, Claim>): unknown => {
  const keep = (ids: string[]): string[] => [...new Set(ids.filter((id) => claims.has(id)))];
  const status = (s: Status, ids: string[]): Status => {
    if (ids.length === 0) return 'not_found';
    if (s === 'not_found') return 'confirmed';
    if (s === 'conditional' && !ids.some((id) => claims.get(id)?.qualifier)) return 'confirmed';
    return s; // `disputed` unchanged: server-only rule
  };
  switch (b.view) {
    case 'answer': {
      const claim_ids = keep(b.props.claim_ids);
      return claim_ids.length > 0 ? { ...b, props: { ...b.props, claim_ids } } : null;
    }
    case 'variety_card': {
      const attributes = b.props.attributes.map((a) => {
        const claim_ids = keep(a.claim_ids);
        return { ...a, claim_ids, status: status(a.status, claim_ids) };
      });
      return attributes.some((a) => a.claim_ids.length > 0) ? { ...b, props: { ...b.props, attributes } } : null;
    }
    case 'comparison': {
      const rows = b.props.rows
        .map((r) => ({
          ...r,
          cells: r.cells.map((x) => {
            const claim_ids = keep(x.claim_ids);
            return { ...x, claim_ids, status: status(x.status, claim_ids) };
          }),
        }))
        .filter((r) => r.cells.some((x) => x.claim_ids.length > 0));
      return rows.length > 0 ? { ...b, props: { ...b.props, rows } } : null;
    }
    case 'value_list': {
      const items = b.props.items
        .map((i) => {
          const claim_ids = keep(i.claim_ids);
          return i.status === undefined ? { ...i, claim_ids } : { ...i, claim_ids, status: status(i.status, claim_ids) };
        })
        .filter((i) => i.claim_ids.length > 0);
      return items.length > 0 ? { ...b, props: { ...b.props, items } } : null;
    }
    case 'disputes': {
      const positions = b.props.positions.map((p) => ({ claim_ids: keep(p.claim_ids) })).filter((p) => p.claim_ids.length > 0);
      return positions.length >= c.disputePositions.min ? { ...b, props: { ...b.props, positions } } : null;
    }
    case 'not_found':
      return b;
  }
};

const normalize = <B extends AnyBlock>(
  raw: { claims: unknown; blocks: unknown },
  allowedSourceIds: ReadonlySet<number>,
  mode: Mode,
  revalidate: (b: unknown) => B | null,
  notFound: (reason: NotFoundReason) => B,
): NormalizedAnswer<B> => {
  const all = parseClaims(raw.claims, allowedSourceIds);
  const parsed = asArray(raw.blocks)
    .map((b) => parseBlock(b, mode))
    .filter((b): b is AnyBlock => b !== null);
  const select = (claims: Claim[]): { blocks: B[]; claims: Claim[] } => {
    const byId = new Map(claims.map((x) => [x.id, x]));
    const blocks = parsed
      .filter((b) => b.view !== 'not_found')
      .map((b) => revalidate(pruneBlock(b, byId)))
      .filter((b): b is B => b !== null)
      .slice(0, c.maxBlocks);
    const used = new Set(blocks.flatMap(blockClaimIds));
    return { blocks, claims: claims.filter((x) => used.has(x.id)) };
  };
  let out = select(all);
  if (out.claims.length > c.maxClaimsPerAnswer) out = select(out.claims.slice(0, c.maxClaimsPerAnswer));
  if (out.blocks.length > 0) return { status: 'ok', ...out };
  const modelNotFound = parsed.find((b) => b.view === 'not_found');
  const reason = modelNotFound?.view === 'not_found' ? modelNotFound.props.reason : 'insufficient';
  return { status: 'not_found', claims: [], blocks: [notFound(reason)] };
};

const revalidateWith =
  <B>(schema: z.ZodType<B>) =>
  (b: unknown): B | null => {
    const p = schema.safeParse(b);
    return p.success ? p.data : null;
  };

/** Server: the LLM's output. Labels may be missing; the server fills them from config afterwards. */
export const normalizeModelOutput = (
  raw: { claims: unknown; blocks: unknown },
  allowedSourceIds: ReadonlySet<number>,
): NormalizedAnswer<ModelBlock> =>
  normalize(raw, allowedSourceIds, 'model', revalidateWith(modelBlockSchema), (reason) => ({ view: 'not_found', props: { reason } }));

/** Client: the blocks of an `ask` response (labels required). */
export const normalizeResponse = (
  raw: { claims: unknown; blocks: unknown },
  allowedSourceIds: ReadonlySet<number>,
): NormalizedAnswer<Block> =>
  normalize(raw, allowedSourceIds, 'response', revalidateWith(blockSchema), (reason) => ({ view: 'not_found', props: { reason } }));

/**
 * Server: the summary shown in «Звідки це», cut EXACTLY like the SQL `kf_prefix` of search_documents, so «коротко» is
 * identical in search results and in AI answers:
 *   case when length(kf) > snip then regexp_replace(left(kf, snip), '\s\S*$', '') || '…' else kf end
 * `n` counts code points (like SQL left()). Extra guard the SQL does not need: if the result would exceed the client's
 * UTF-16 cap (only text full of astral characters such as emoji), `n` is lowered to fit. null / '' pass through.
 */
export const truncateSummary = (s: string | null, n: number = c.summaryChars): string | null => {
  if (s === null) return null;
  const cps = Array.from(s); // code points: never split a surrogate pair
  if (cps.length <= n && s.length <= c.maxSummaryChars) return s;
  let k = Math.min(n, cps.length);
  let units = 0;
  for (let i = 0; i < k; i++) {
    units += cps[i]!.length;
    if (units > c.maxSummaryChars - 1) k = i; // leave room for «…»; ends the loop
  }
  return `${cps.slice(0, k).join('').replace(/\s\S*$/, '')}…`;
};

/** UI helper: the summary to show after «Коротко:», or null when there is none (then the label is not shown). */
export const summaryText = (s: SourceRef): string | null => (s.summary !== null && s.summary.trim() !== '' ? s.summary : null);

const envelopeSchema = z.object({
  status: z.string(),
  claims: z.unknown(),
  blocks: z.unknown(),
  sources: z.unknown(),
  clarifications: z.unknown().optional(),
  quota: quotaSchema,
});

const AI_STATUSES: readonly string[] = ['ok', 'not_found'] satisfies AskStatus[];
const OTHER_STATUSES = ['user_limit_reached', 'global_limit_reached', 'ai_unavailable'] as const satisfies AskStatus[];
const isOtherStatus = (s: string): s is (typeof OTHER_STATUSES)[number] => (OTHER_STATUSES as readonly string[]).includes(s);

/** Each clarification on its own: an invalid one, a repeated dispute or one without a known source is dropped alone. */
const parseClarifications = (raw: unknown, sources: ReadonlyMap<number, SourceRef>): Clarification[] => {
  const out = new Map<number, Clarification>();
  for (const item of asArray(raw).slice(0, c.maxClarifications * 4)) {
    const p = clarificationSchema.safeParse(item);
    if (!p.success || out.has(p.data.dispute_id) || out.size >= c.maxClarifications) continue;
    const source_ids = [...new Set(p.data.source_ids.filter((id) => sources.has(id)))];
    if (source_ids.length > 0) out.set(p.data.dispute_id, { ...p.data, source_ids });
  }
  return [...out.values()];
};

/**
 * Client side: parse an `ask` response with the same rules as the server. The status of an AI answer is recomputed
 * (`ok` with nothing valid left → `not_found`). Returns null when the envelope itself is unusable (unknown status, no
 * valid quota): the UI then shows its error state. Clarifications of settled disputes are kept with an `ok` answer
 * only. Sources that neither a surviving claim nor a clarification cites are dropped, so the «Звідки це» sheet never
 * lists more than the answer uses.
 */
export const parseAskResponse = (raw: unknown): AskResponse | null => {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) return null;
  const { status, quota } = env.data;
  if (isOtherStatus(status)) return { status, claims: [], blocks: [], sources: [], quota };
  if (!AI_STATUSES.includes(status)) return null;
  const sources = new Map<number, SourceRef>();
  for (const s of asArray(env.data.sources)) {
    const p = sourceRefSchema.safeParse(s);
    if (p.success && !sources.has(p.data.id) && sources.size < c.maxSources) sources.set(p.data.id, p.data);
  }
  const n = normalizeResponse({ claims: env.data.claims, blocks: env.data.blocks }, new Set(sources.keys()));
  const clarifications = n.status === 'ok' ? parseClarifications(env.data.clarifications, sources) : [];
  const cited = new Set([...n.claims, ...clarifications].flatMap((x) => x.source_ids));
  const out: AskResponse = {
    ...n,
    sources: [...sources.values()].filter((s) => cited.has(s.id)),
    ...(clarifications.length ? { clarifications } : {}),
    quota,
  };
  return askResponseSchema.safeParse(out).success ? out : null;
};
