// The closed UI block catalog of «Запитати AI» (CLAUDE.md «Agentic UI v1»): zod schemas for the model's output, the
// `ask` response envelope, every block's props and SourceRef. Single source of truth for the Edge Function `ask`
// (Deno: map `zod` to `npm:zod@4.6.7` in the function's deno.json), the Node unit tests and the Angular app (web/,
// through the `@ui-catalog/*` tsconfig path). No Node/Deno-specific imports.
//
// Two shapes of the same blocks:
//   - model blocks: what the LLM returns (labels optional, the server fills them from config);
//   - response blocks: what `ask` sends to the client (every variety attribute / comparison row carries its label).
// Unknown keys are stripped (zod default). Cross-references (claim ids, source ids) and the "drop, do not fail" rules
// live in ./validate.ts.
import * as z from 'zod'; // namespace import: tree-shakes ~3x better than { z } (bundle size)
import { catalogConfig as c } from './catalog.config.ts';

export const VIEWS = ['answer', 'variety_card', 'comparison', 'value_list', 'disputes', 'not_found'] as const;
export type View = (typeof VIEWS)[number];

export const ATTRIBUTE_STATUSES = ['confirmed', 'conditional', 'disputed', 'not_found'] as const;
export const ASK_STATUSES = ['ok', 'not_found', 'user_limit_reached', 'global_limit_reached', 'ai_unavailable'] as const;
export type AskStatus = (typeof ASK_STATUSES)[number];

const isHttpsUrl = (s: string): boolean => {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
};

// ---- primitives ------------------------------------------------------------------------------------------------------
export const claimIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,16}$/);
export const sourceIdSchema = z.number().int().positive();
export const slugSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export const attributeStatusSchema = z.enum(ATTRIBUTE_STATUSES);
const text = (max: number) => z.string().trim().min(1).max(max);
const claimIds = (min: number) => z.array(claimIdSchema).min(min).max(c.maxClaimsPerRef);

// ---- claims and sources ----------------------------------------------------------------------------------------------
export const claimSchema = z.object({
  id: claimIdSchema,
  text: text(c.maxClaimChars),
  source_ids: z.array(sourceIdSchema).min(1).max(c.maxSourcesPerClaim),
  qualifier: text(c.maxQualifierChars).optional(),
});

/** Built by the SERVER from the database, never by the model. */
export const sourceRefSchema = z.object({
  id: sourceIdSchema,
  source_name: text(c.maxTextChars),
  doc_type: slugSchema,
  url: z.string().max(2048).refine(isHttpsUrl, 'https only'), // with the video timestamp where there is one
  date: z.string().max(20).nullable(),
  date_approx: z.boolean(),
  media_title: text(c.maxTextChars).nullable(),
  // Video moment: «m:ss» / «mm:ss» (00:00–59:59) or «h:mm:ss» (hours 0–23). Minutes and seconds are 00–59.
  time: z
    .string()
    .regex(/^(?:(?:[01]?\d|2[0-3]):)?[0-5]?\d:[0-5]\d$/)
    .nullable(),
  // key_facts prefix (snippet_kind = summary), original language. null or '' = no summary: a VALID state (an empty
  // key_facts; the search SQL returns ''), never a reason to drop the source. The UI then shows only the source line
  // and the «Дивитися з…» link, without «Коротко:».
  // The server builds it with truncateSummary() (validate.ts), the same cut as the search snippet (ask/sources.ts), so
  // an over-long summary is shortened on the server and never makes the client drop the source.
  summary: z.string().max(c.maxSummaryChars).nullable(),
});

export const quotaSchema = z
  .object({
    user_remaining: z.number().int().min(0),
    user_limit: z.number().int().min(0),
    global_exhausted: z.boolean(),
    resets_at: z.iso.datetime(), // UTC; the UI shows it in the browser's time zone
  })
  .refine((q) => q.user_remaining <= q.user_limit, 'user_remaining exceeds user_limit');

// ---- block props -----------------------------------------------------------------------------------------------------
export const answerPropsSchema = z.object({
  claim_ids: claimIds(1),
  emphasis: z.literal('timing').optional(),
});

const attributeModel = z.object({ key: slugSchema, status: attributeStatusSchema, claim_ids: claimIds(0) });
const attributeResponse = attributeModel.extend({ label: text(c.maxLabelChars) });

const varietyCardBase = { crop: slugSchema, variety: text(c.maxTextChars) };
export const varietyCardModelPropsSchema = z.object({
  ...varietyCardBase,
  attributes: z.array(attributeModel).min(1).max(c.maxAttributes),
});
export const varietyCardPropsSchema = z.object({
  ...varietyCardBase,
  attributes: z.array(attributeResponse).min(1).max(c.maxAttributes),
});

const cellSchema = z.object({ subject: text(c.maxTextChars), status: attributeStatusSchema, claim_ids: claimIds(0) });
const comparisonBase = {
  crop: slugSchema,
  subjects: z.array(text(c.maxTextChars)).min(c.comparisonSubjects.min).max(c.comparisonSubjects.max),
  context: z.array(text(c.maxLabelChars)).max(4).optional(), // e.g. «ВСЛ-2»: shared conditions, no facts
};
// A row is a config attribute `key` or a free `label` (rootstocks, practices); the label carries no facts.
const rowModel = z
  .object({ key: slugSchema.optional(), label: text(c.maxLabelChars).optional(), cells: z.array(cellSchema).min(1) })
  .refine((r) => r.key !== undefined || r.label !== undefined, 'row needs key or label');
const rowResponse = z.object({
  key: slugSchema.optional(),
  label: text(c.maxLabelChars),
  cells: z.array(cellSchema).min(1),
});
const subjectsCovered = (p: { subjects: string[]; rows: { cells: { subject: string }[] }[] }): boolean =>
  new Set(p.subjects).size === p.subjects.length &&
  p.rows.every((r) => r.cells.length <= p.subjects.length && r.cells.every((x) => p.subjects.includes(x.subject)));
export const comparisonModelPropsSchema = z
  .object({ ...comparisonBase, rows: z.array(rowModel).min(1).max(c.maxComparisonRows) })
  .refine(subjectsCovered, 'cells must name listed subjects');
export const comparisonPropsSchema = z
  .object({ ...comparisonBase, rows: z.array(rowResponse).min(1).max(c.maxComparisonRows) })
  .refine(subjectsCovered, 'cells must name listed subjects');

export const valueListPropsSchema = z.object({
  label: text(c.maxLabelChars),
  items: z
    .array(z.object({ value: text(c.maxValueChars), claim_ids: claimIds(1), status: attributeStatusSchema.optional() }))
    .min(1)
    .max(c.maxListItems),
});

export const disputesPropsSchema = z.object({
  dispute_ids: z.array(z.number().int().positive()).max(4).optional(),
  topic: text(c.maxTopicChars),
  positions: z
    .array(z.object({ claim_ids: claimIds(1) }))
    .min(c.disputePositions.min)
    .max(c.disputePositions.max),
});

export const notFoundPropsSchema = z.object({ reason: z.enum(['out_of_scope', 'insufficient']) });

// ---- blocks ----------------------------------------------------------------------------------------------------------
const block = <V extends View, P extends z.ZodType>(view: V, props: P) => z.object({ view: z.literal(view), props });

export const responseBlockSchemas = {
  answer: block('answer', answerPropsSchema),
  variety_card: block('variety_card', varietyCardPropsSchema),
  comparison: block('comparison', comparisonPropsSchema),
  value_list: block('value_list', valueListPropsSchema),
  disputes: block('disputes', disputesPropsSchema),
  not_found: block('not_found', notFoundPropsSchema),
} as const;

export const modelBlockSchemas = {
  ...responseBlockSchemas,
  variety_card: block('variety_card', varietyCardModelPropsSchema),
  comparison: block('comparison', comparisonModelPropsSchema),
} as const;

export const blockSchema = z.discriminatedUnion('view', Object.values(responseBlockSchemas) as [
  (typeof responseBlockSchemas)[View],
  ...(typeof responseBlockSchemas)[View][],
]);
export const modelBlockSchema = z.discriminatedUnion('view', Object.values(modelBlockSchemas) as [
  (typeof modelBlockSchemas)[View],
  ...(typeof modelBlockSchemas)[View][],
]);

export type Claim = z.infer<typeof claimSchema>;
export type Clarification = z.infer<typeof clarificationSchema>;
export type SourceRef = z.infer<typeof sourceRefSchema>;
export type Quota = z.infer<typeof quotaSchema>;
export type Block = z.infer<typeof blockSchema>;
export type ModelBlock = z.infer<typeof modelBlockSchema>;
export type BlockOf<V extends View> = Extract<Block, { view: V }>;
export type BlockProps<V extends View> = BlockOf<V>['props'];

/** Every claim id a block references (in order, may repeat). */
export const blockClaimIds = (b: Block | ModelBlock): string[] => {
  switch (b.view) {
    case 'answer':
      return b.props.claim_ids;
    case 'variety_card':
      return b.props.attributes.flatMap((a) => a.claim_ids);
    case 'comparison':
      return b.props.rows.flatMap((r) => r.cells.flatMap((x) => x.claim_ids));
    case 'value_list':
      return b.props.items.flatMap((i) => i.claim_ids);
    case 'disputes':
      return b.props.positions.flatMap((p) => p.claim_ids);
    case 'not_found':
      return [];
  }
};

// ---- what the model returns (also the source of the structured-output JSON Schema) -----------------------------------
export const modelOutputSchema = z.object({
  claims: z.array(claimSchema).max(c.maxClaimsPerAnswer),
  blocks: z.array(modelBlockSchema).min(1).max(c.maxBlocks),
});
export type ModelOutput = z.infer<typeof modelOutputSchema>;

/**
 * JSON Schema generated from modelOutputSchema (zod `toJSONSchema`, input side). Refinements are not representable and
 * are re-checked on the server.
 *
 * Not sent to a provider as is (`oneOf`, `const`, `pattern`, optional fields): `ask/provider-schema.ts` derives the
 * provider-compatible form. zod stays the source of truth: the parsed output is validated with it.
 */
export const modelOutputJsonSchema = (): Record<string, unknown> => z.toJSONSchema(modelOutputSchema, { io: 'input' });

// ---- the `ask` response (strict: what a valid response looks like after ./validate.ts) --------------------------------
const AI_ANSWERED: readonly AskStatus[] = ['ok', 'not_found'];

/**
 * A SETTLED dispute touching the answer: the owner-reviewed line and the records carrying it. Written by the server
 * from the database, never by the model; shown as «Уточнено автором» / «Залежить від умов» (or the dispute's own
 * caption), not as an open conflict.
 */
export const clarificationSchema = z.object({
  dispute_id: z.number().int().positive(),
  status: z.enum(['resolved', 'conditional']),
  caption: text(c.maxLabelChars).optional(), // replaces the default caption of the status
  text: text(c.maxClaimChars),
  source_ids: z.array(z.number().int().positive()).min(1).max(c.maxSourcesPerClaim),
});

export const askResponseSchema = z
  .object({
    status: z.enum(ASK_STATUSES),
    claims: z.array(claimSchema).max(c.maxClaimsPerAnswer),
    blocks: z.array(blockSchema).max(c.maxBlocks), // 1..maxBlocks for ok / not_found, empty for limits / unavailable
    sources: z.array(sourceRefSchema).max(c.maxSources),
    clarifications: z.array(clarificationSchema).max(c.maxClarifications).optional(), // only with `ok`
    quota: quotaSchema,
  })
  .superRefine((r, ctx) => {
    const issue = (message: string): void => ctx.addIssue({ code: 'custom', message });
    const notFound = r.blocks.filter((b) => b.view === 'not_found').length;
    if (r.status === 'ok' && (r.blocks.length === 0 || notFound > 0)) issue('ok needs blocks and no not_found');
    if (r.status === 'not_found' && (r.blocks.length !== 1 || notFound !== 1 || r.claims.length > 0)) {
      issue('not_found is exactly one not_found block and no claims');
    }
    if (!AI_ANSWERED.includes(r.status) && (r.blocks.length > 0 || r.claims.length > 0 || r.sources.length > 0)) {
      issue(`${r.status} carries no answer`);
    }
    const claimIdsSeen = new Set(r.claims.map((x) => x.id));
    if (claimIdsSeen.size !== r.claims.length) issue('duplicate claim id');
    const sourceIds = new Set(r.sources.map((s) => s.id));
    if (sourceIds.size !== r.sources.length) issue('duplicate source id');
    if (r.claims.some((x) => x.source_ids.some((id) => !sourceIds.has(id)))) issue('claim cites an unknown source');
    if (r.status !== 'ok' && r.clarifications?.length) issue('clarifications only with an answer');
    if (r.clarifications?.some((x) => x.source_ids.some((id) => !sourceIds.has(id)))) issue('clarification cites an unknown source');
    if (r.blocks.some((b) => blockClaimIds(b).some((id) => !claimIdsSeen.has(id)))) issue('block cites an unknown claim');
  });
export type AskResponse = z.infer<typeof askResponseSchema>;
