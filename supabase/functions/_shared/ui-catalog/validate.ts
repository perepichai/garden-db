// "Drop, do not fail" validation shared by the server (`ask`, on the model's output) and the client (web/, on the `ask`
// response). Rules (CLAUDE.md «Agentic UI v1» → «Block catalog», «Attribute status»):
//   - a block failing its schema is dropped, the others stay; an unknown view becomes `answer` if it carries
//     `props.claim_ids`, else it is dropped;
//   - claims: invalid ones dropped; source ids outside THIS query's set removed; claims left without sources dropped;
//   - block references to missing claims are removed; blocks / items / positions left empty are dropped;
//   - attribute status: `not_found` ⇔ 0 valid claims; `conditional` needs a claim with a qualifier, else `confirmed`.
//     (`disputed` needs content hashes or a published dispute: enforced on the server only.)
//   - `not_found` is exclusive: dropped next to other blocks; zero blocks left → a single `not_found` block;
//   - claims no block references are dropped; at most maxBlocks blocks.
import { catalogConfig as c } from './catalog.config.ts';
import {
  type AskResponse,
  type AskStatus,
  type Block,
  type Claim,
  type ModelBlock,
  type SourceRef,
  ATTRIBUTE_STATUSES,
  VIEWS,
  askResponseSchema,
  blockClaimIds,
  claimSchema,
  modelBlockSchemas,
  quotaSchema,
  responseBlockSchemas,
  sourceRefSchema,
} from './schemas.ts';
import * as z from 'zod';

type Mode = 'model' | 'response';
type AnyBlock = Block | ModelBlock;
type Status = (typeof ATTRIBUTE_STATUSES)[number];

export interface NormalizedAnswer<B> {
  status: 'ok' | 'not_found';
  claims: Claim[];
  blocks: B[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const cleanClaims = (raw: unknown, allowedSourceIds: ReadonlySet<number>): Map<string, Claim> => {
  const out = new Map<string, Claim>();
  for (const item of asArray(raw)) {
    const p = claimSchema.safeParse(item);
    if (!p.success || out.has(p.data.id)) continue;
    const source_ids = [...new Set(p.data.source_ids.filter((id) => allowedSourceIds.has(id)))];
    if (source_ids.length > 0) out.set(p.data.id, { ...p.data, source_ids });
    if (out.size >= c.maxClaimsPerAnswer) break;
  }
  return out;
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

/** Removes references to missing claims, re-derives statuses, drops what is left empty. */
const pruneBlock = (b: AnyBlock, claims: ReadonlyMap<string, Claim>): AnyBlock | null => {
  const keep = (ids: string[]): string[] => [...new Set(ids.filter((id) => claims.has(id)))];
  const status = (s: Status, ids: string[]): Status => {
    if (ids.length === 0) return 'not_found';
    if (s === 'not_found') return 'confirmed';
    if (s === 'conditional' && !ids.some((id) => claims.get(id)?.qualifier)) return 'confirmed';
    return s;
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
      return attributes.some((a) => a.claim_ids.length > 0) ? ({ ...b, props: { ...b.props, attributes } } as AnyBlock) : null;
    }
    case 'comparison': {
      const rows = b.props.rows.map((r) => ({
        ...r,
        cells: r.cells.map((x) => {
          const claim_ids = keep(x.claim_ids);
          return { ...x, claim_ids, status: status(x.status, claim_ids) };
        }),
      }));
      const filled = rows.filter((r) => r.cells.some((x) => x.claim_ids.length > 0));
      return filled.length > 0 ? ({ ...b, props: { ...b.props, rows: filled } } as AnyBlock) : null;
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

/**
 * Validates claims + blocks against the catalog. `mode: 'model'` = the LLM's output on the server (labels may be missing,
 * the server fills them afterwards); `mode: 'response'` = the `ask` response on the client.
 */
export const normalizeAnswer = <M extends Mode>(
  raw: { claims: unknown; blocks: unknown },
  allowedSourceIds: ReadonlySet<number>,
  mode: M,
): NormalizedAnswer<M extends 'response' ? Block : ModelBlock> => {
  const claims = cleanClaims(raw.claims, allowedSourceIds);
  const parsed = asArray(raw.blocks)
    .map((b) => parseBlock(b, mode))
    .filter((b): b is AnyBlock => b !== null);
  const pruned = parsed.map((b) => pruneBlock(b, claims)).filter((b): b is AnyBlock => b !== null);
  const answers = pruned.filter((b) => b.view !== 'not_found').slice(0, c.maxBlocks);
  if (answers.length === 0) {
    const nf = pruned.find((b) => b.view === 'not_found') ?? { view: 'not_found', props: { reason: 'insufficient' } };
    return { status: 'not_found', claims: [], blocks: [nf] as never };
  }
  const used = new Set(answers.flatMap(blockClaimIds));
  return { status: 'ok', claims: [...claims.values()].filter((x) => used.has(x.id)), blocks: answers as never };
};

const envelopeSchema = z.object({
  status: z.string(),
  claims: z.unknown(),
  blocks: z.unknown(),
  sources: z.unknown(),
  quota: quotaSchema,
});

const AI_STATUSES: readonly AskStatus[] = ['ok', 'not_found'];
const OTHER_STATUSES: readonly AskStatus[] = ['user_limit_reached', 'global_limit_reached', 'ai_unavailable'];

/**
 * Client side: parse an `ask` response with the same rules as the server. Returns null when the envelope itself is
 * unusable (unknown status, no valid quota): the UI then shows its error state. Sources no surviving claim cites are
 * dropped, so the «Звідки це» sheet never lists more than the answer uses.
 */
export const parseAskResponse = (raw: unknown): AskResponse | null => {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) return null;
  const { status, quota } = env.data;
  if (OTHER_STATUSES.includes(status as AskStatus)) {
    return { status: status as AskStatus, claims: [], blocks: [], sources: [], quota };
  }
  if (!AI_STATUSES.includes(status as AskStatus)) return null;
  const sources = new Map<number, SourceRef>();
  for (const s of asArray(env.data.sources)) {
    const p = sourceRefSchema.safeParse(s);
    if (p.success && !sources.has(p.data.id) && sources.size < c.maxSources) sources.set(p.data.id, p.data);
  }
  const n = normalizeAnswer({ claims: env.data.claims, blocks: env.data.blocks }, new Set(sources.keys()), 'response');
  const cited = new Set(n.claims.flatMap((x) => x.source_ids));
  const out: AskResponse = { ...n, sources: [...sources.values()].filter((s) => cited.has(s.id)), quota };
  return askResponseSchema.safeParse(out).success ? out : null;
};
