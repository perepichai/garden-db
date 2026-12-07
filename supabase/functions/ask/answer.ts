// The model's reply -> the answer sent to the client. Pure. Nothing the model wrote is trusted: shape (shared zod
// schemas), sources (only what THIS call was given), text rules, names against the vocabulary, status rules, labels
// from config. A fact survives only as a claim with sources.
import { cropAttributes } from '../_shared/crops.config.ts';
import { catalogConfig as c } from '../_shared/ui-catalog/catalog.config.ts';
import { blockClaimIds, type AskResponse, type Block, type Claim, type Clarification, type ModelBlock, type SourceRef } from '../_shared/ui-catalog/schemas.ts';
import { normalizeModelOutput, normalizeResponse } from '../_shared/ui-catalog/validate.ts';
import { excerpt } from './context.ts';
import type { SynonymRow } from './entities.ts';
import { dropNulls } from './provider-schema.ts';
import type { ContextEntry, Dispute } from './retrieval.ts';
import { shownSummary, toSourceRef } from './sources.ts';
import { copiesSource, nameFlag, plainText, words } from './text.ts';

export interface Grounding {
  /** The entries given to the model, in prompt order (source number = index + 1). */
  entries: readonly ContextEntry[];
  disputes: readonly Dispute[];
  synonyms: readonly SynonymRow[];
  question: string;
}

export interface Finished {
  answer: Omit<AskResponse, 'quota'>;
  nameFlag: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Every string of the reply as plain text; ids, keys and enums survive this unchanged. */
const clean = (v: unknown): unknown => {
  if (typeof v === 'string') return plainText(v);
  if (Array.isArray(v)) return v.map(clean);
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
};

const bareCondition = (q: string): string => q.replace(/^(?:якщо|если)(?=[\s,:]|$)[\s,:]*/iu, '').replace(/[\s.,;:!?…]+$/u, '');

const short = (v: unknown, max: number): unknown => (typeof v === 'string' && v.length > max ? excerpt(v, max - 1) : v);

/**
 * One over-long field must not cost the whole block: labels and the topic carry no facts and are shortened; a value or
 * a context entry cannot be shortened without changing it, so only that entry goes. A list left empty keeps its claims
 * as paragraphs.
 */
const fitBlocks = (blocks: unknown): unknown[] =>
  list(blocks).map((b) => {
    if (!isObj(b) || !isObj(b.props)) return b;
    const p = b.props;
    if (b.view === 'comparison') {
      const rows = list(p.rows).slice(0, c.maxComparisonRows).map((r) => (isObj(r) && r.label !== undefined ? { ...r, label: short(r.label, c.maxLabelChars) } : r));
      const context = Array.isArray(p.context) ? p.context.filter((x) => typeof x === 'string' && x && x.length <= c.maxLabelChars).slice(0, 4) : undefined;
      return { ...b, props: { ...p, rows, context: context?.length ? context : undefined } };
    }
    if (b.view === 'value_list') {
      const all = list(p.items);
      const items = all.filter((i) => isObj(i) && typeof i.value === 'string' && i.value.length <= c.maxValueChars).slice(0, c.maxListItems);
      if (items.length === 0) {
        const claim_ids = [...new Set(all.flatMap((i) => (isObj(i) ? list(i.claim_ids) : [])))].slice(0, c.maxClaimsPerRef);
        return { view: 'answer', props: { claim_ids } };
      }
      return { ...b, props: { ...p, label: short(p.label, c.maxLabelChars), items } };
    }
    if (b.view === 'disputes') return { ...b, props: { ...p, topic: short(p.topic, c.maxTopicChars) } };
    return b;
  });

/** Source numbers -> database ids (all records of an identical text), copied passages and unusable claims removed. */
const prepareClaims = (raw: unknown, entries: readonly ContextEntry[]): Obj[] =>
  list(raw).flatMap((item) => {
    if (!isObj(item) || typeof item.text !== 'string') return [];
    const cited = [...new Set(list(item.source_ids))].flatMap((n) => (typeof n === 'number' ? (entries[n - 1] ?? []) : []));
    if (cited.length === 0) return [];
    // against the full texts behind the sources (a passage copied from an uncited source is a copy too). NOT against
    // the shown summary: it is already public as «коротко», and it is now all the model gets, so a close restatement
    // of it is the expected answer, not a reproduction of a third-party passage (#37).
    if (copiesSource(item.text, entries.map((e) => e.doc.text_clean))) return [];
    const source_ids = [...new Set(cited.flatMap((e) => e.source_ids))].slice(0, c.maxSourcesPerClaim);
    const qualifier = typeof item.qualifier === 'string' ? bareCondition(item.qualifier) : '';
    const { qualifier: _, ...rest } = item;
    return [{ ...rest, source_ids, ...(qualifier ? { qualifier } : {}) }];
  });

/** Resolves a name the model wrote: the vocabulary's canonical form, else the name if the material really has it. */
const nameResolver = (g: Grounding) => {
  const canonical = new Map<string, { name: string; type: string }>();
  for (const r of g.synonyms) {
    for (const v of [r.canonical, ...(Array.isArray(r.variants) ? r.variants : [])]) {
      const key = typeof v === 'string' ? words(v).join(' ') : '';
      if (key && !canonical.has(key)) canonical.set(key, { name: r.canonical, type: r.entity_type });
    }
  }
  const spellings = (name: string): string[] => {
    const key = words(name).join(' ');
    const hit = canonical.get(key);
    if (!hit) return [key];
    return [...canonical].filter(([, v]) => v.name === hit.name && v.type === hit.type).map(([k]) => k);
  };
  const appears = (name: string, texts: readonly string[]): boolean => {
    const wanted = spellings(name).filter(Boolean);
    return texts.some((t) => {
      const hay = ` ${words(t).join(' ')} `;
      return wanted.some((w) => hay.includes(` ${w} `));
    });
  };
  return { find: (name: string) => canonical.get(words(name).join(' ')), appears };
};

/** What stands around each claim: the variety and attribute of a card, the subject and row of a table, a list's label. */
const claimFrames = (blocks: readonly ModelBlock[]): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  const add = (ids: readonly string[], ...text: string[]): void => {
    for (const id of ids) out.set(id, [...(out.get(id) ?? []), ...text]);
  };
  for (const b of blocks) {
    if (b.view === 'variety_card') {
      for (const a of b.props.attributes) add(a.claim_ids, b.props.variety, cropAttributes[b.props.crop]?.find((x) => x.key === a.key)?.label ?? '');
    } else if (b.view === 'comparison') {
      for (const r of b.props.rows) {
        const label = cropAttributes[b.props.crop]?.find((x) => x.key === r.key)?.label ?? r.label ?? '';
        for (const cell of r.cells) add(cell.claim_ids, cell.subject, label);
      }
    } else if (b.view === 'value_list') {
      for (const i of b.props.items) add(i.claim_ids, b.props.label, i.value);
    }
  }
  return out;
};

/** The expressions of a dispute; an unusable one makes the dispute about nothing (never about everything). */
const compile = (patterns: readonly string[] | null | undefined): RegExp[] => {
  try {
    return (patterns ?? []).map((p) => new RegExp(p, 'iu'));
  } catch {
    return [];
  }
};

export const finishAnswer = (output: unknown, g: Grounding): Finished => {
  const raw = clean(dropNulls(output));
  const reply = isObj(raw) ? raw : {};
  const refs = new Map<number, SourceRef>();
  const textOf = new Map<number, string>();
  const hashOf = new Map<number, string>();
  for (const e of g.entries) {
    for (const ref of e.refs) {
      refs.set(ref.id, ref);
      // what the site shows of the record (#37): a name the model writes must stand there, not only in the hidden text.
      // The media title is not sent to the model, but the site shows it in the source line, so a name in it is checkable.
      textOf.set(ref.id, `${shownSummary(e.doc) ?? ''}\n${e.doc.media_title ?? ''}`);
      hashOf.set(ref.id, e.doc.content_hash);
    }
  }

  const n = normalizeModelOutput({ claims: prepareClaims(reply.claims, g.entries), blocks: fitBlocks(reply.blocks) }, new Set(refs.keys()));
  const claims = new Map(n.claims.map((x) => [x.id, x]));
  const names = nameResolver(g);
  const material = [g.question, ...textOf.values()];
  const cited = (ids: readonly string[]): number[] => ids.flatMap((id) => claims.get(id)?.source_ids ?? []);
  /** «disputed» needs two claims resting on two different texts (or a published dispute, below). */
  const differ = (ids: readonly string[]): boolean => new Set(ids).size >= 2 && new Set(cited(ids).map((s) => hashOf.get(s))).size >= 2;
  // only an OPEN dispute is a conflict; a settled one is answered by its resolution line (clarifications below)
  const open = g.disputes.filter((d) => d.status === 'open');
  // settled only with a visible record that carries the resolution: without one the line is not shown at all
  const settled = g.disputes.filter((d) => d.status !== 'open' && !!d.resolution && !!d.resolution_documents?.length);
  const published = new Set(open.map((d) => d.id));
  const touches = (d: Dispute, sources: ReadonlySet<number>): boolean => d.document_ids.some((id) => sources.has(id));
  const underDispute = (ids: readonly string[]): boolean => {
    const sources = new Set(cited(ids));
    return open.some((d) => touches(d, sources));
  };
  // A settled dispute concerns a claim only by TOPIC (its expressions, against the claim, its condition and the card or
  // table it stands in) and through its linked records: a record can hold facts on several topics.
  const frames = claimFrames(n.blocks);
  const expressions = new Map(settled.map((d) => [d.id, compile(d.topic_match)]));
  const onTopic = (d: Dispute, id: string): boolean => {
    const claim = claims.get(id);
    const wanted = expressions.get(d.id)!;
    if (!claim || wanted.length === 0) return false;
    const text = [claim.text, claim.qualifier ?? '', ...(frames.get(id) ?? [])].join(' ');
    return wanted.every((r) => r.test(text));
  };
  const onRecords = (d: Dispute, id: string): boolean => touches(d, new Set(cited([id])));
  /** ALL the claims are on one settled dispute's topic and at least one rests on its records. */
  const isSettled = (ids: readonly string[]): boolean =>
    !underDispute(ids) && ids.length > 0 && settled.some((d) => ids.every((id) => onTopic(d, id)) && ids.some((id) => onRecords(d, id)));
  type Status = 'confirmed' | 'conditional' | 'disputed' | 'not_found';
  const status = (s: Status, ids: readonly string[]): Status =>
    s === 'disputed' && (isSettled(ids) || (!differ(ids) && !underDispute(ids))) ? 'confirmed' : s;
  const merge = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])].slice(0, c.maxClaimsPerRef);

  /** A block whose frame cannot be trusted keeps its claims, as plain paragraphs. */
  const asAnswer = (b: ModelBlock): Block => ({ view: 'answer', props: { claim_ids: [...new Set(blockClaimIds(b))].slice(0, c.maxClaimsPerRef) } });

  const shape = (b: ModelBlock): Block | null => {
    switch (b.view) {
      case 'answer':
      case 'not_found':
        return b;
      case 'variety_card': {
        const config = cropAttributes[b.props.crop];
        const variety = names.find(b.props.variety);
        if (!config || variety?.type !== 'variety') return asAnswer(b);
        const attributes = config.map(({ key, label }) => {
          const same = b.props.attributes.filter((a) => a.key === key);
          const claim_ids = same.reduce<string[]>((ids, a) => merge(ids, a.claim_ids), []);
          const first = same.find((a) => a.claim_ids.length > 0);
          return { key, label, claim_ids, status: claim_ids.length === 0 ? ('not_found' as const) : status(first!.status, claim_ids) };
        });
        if (!attributes.some((a) => a.claim_ids.length > 0)) return asAnswer(b);
        return { view: 'variety_card', props: { crop: b.props.crop, variety: variety.name, attributes } };
      }
      case 'comparison': {
        const p = b.props;
        if (!p.subjects.every((s) => names.find(s) || names.appears(s, material))) return asAnswer(b);
        const canon = (s: string): string => names.find(s)?.name ?? s;
        const subjects = p.subjects.map(canon);
        if (new Set(subjects).size !== subjects.length) return asAnswer(b);
        const rows = new Map<string, { key?: string; label: string; cells: Map<string, { status: Status; claim_ids: string[] }> }>();
        for (const r of p.rows) {
          const attr = cropAttributes[p.crop]?.find((a) => a.key === r.key);
          const label = attr?.label ?? r.label;
          if (!label) continue;
          const row = rows.get(attr?.key ?? label) ?? { ...(attr ? { key: attr.key } : {}), label, cells: new Map() };
          for (const cell of r.cells) {
            const subject = canon(cell.subject);
            const seen = row.cells.get(subject);
            row.cells.set(subject, { status: seen?.status ?? cell.status, claim_ids: merge(seen?.claim_ids ?? [], cell.claim_ids) });
          }
          rows.set(attr?.key ?? label, row);
        }
        const out = [...rows.values()].map((r) => ({
          ...(r.key ? { key: r.key } : {}),
          label: r.label,
          cells: [...r.cells].map(([subject, x]) => ({ subject, claim_ids: x.claim_ids, status: status(x.status, x.claim_ids) })),
        }));
        if (out.length === 0) return asAnswer(b);
        const context = p.context?.filter((x) => names.appears(x, material));
        return { view: 'comparison', props: { crop: p.crop, subjects, ...(context?.length ? { context } : {}), rows: out } };
      }
      case 'value_list': {
        const items = new Map<string, { value: string; claim_ids: string[]; status?: Status }>();
        for (const i of b.props.items) {
          // a value must stand in a source one of its claims cites
          if (!names.appears(i.value, cited(i.claim_ids).map((s) => textOf.get(s) ?? ''))) continue;
          const value = names.find(i.value)?.name ?? i.value;
          const seen = items.get(value);
          const claim_ids = merge(seen?.claim_ids ?? [], i.claim_ids);
          items.set(value, { value, claim_ids, ...(i.status ? { status: status(i.status, claim_ids) } : {}) });
        }
        return items.size ? { view: 'value_list', props: { label: b.props.label, items: [...items.values()] } } : asAnswer(b);
      }
      case 'disputes': {
        // a claim stands on one side only
        const taken = new Set<string>();
        const positions = b.props.positions.flatMap((p) => {
          const claim_ids = [...new Set(p.claim_ids)].filter((id) => !taken.has(id));
          for (const id of claim_ids) taken.add(id);
          return claim_ids.length ? [{ claim_ids }] : [];
        });
        const all = [...taken];
        // a published dispute counts only when it is about the records these positions cite
        const on = new Set(cited(all));
        const dispute_ids = b.props.dispute_ids?.filter((id) => g.disputes.some((d) => d.id === id && published.has(id) && d.document_ids.some((x) => on.has(x))));
        const onlySettled = !dispute_ids?.length && isSettled(all);
        if (positions.length < c.disputePositions.min || onlySettled || (!dispute_ids?.length && !differ(all))) return asAnswer(b);
        return { view: 'disputes', props: { topic: b.props.topic, positions, ...(dispute_ids?.length ? { dispute_ids } : {}) } };
      }
    }
  };

  const notFound = (reason: 'out_of_scope' | 'insufficient'): Finished => ({
    answer: { status: 'not_found', claims: [], blocks: [{ view: 'not_found', props: { reason } }], sources: [] },
    nameFlag: false,
  });
  if (n.status === 'not_found') return notFound(n.blocks[0]?.view === 'not_found' ? n.blocks[0].props.reason : 'insufficient');
  let blocks = n.blocks.map(shape).filter((b): b is Block => b !== null);

  const used = new Set(blocks.flatMap(blockClaimIds));
  const sources = new Map<number, SourceRef>();
  // settled disputes the answer is about (a claim on the topic resting on a linked record). One carrying record of each
  // is reserved first, so the source cap never drops a clarification; the others only take what the claims leave free,
  // so clarifications never push the answer out
  const carried: { line: Omit<Clarification, 'source_ids'>; records: SourceRef[] }[] = settled
    .filter((d) => [...used].some((id) => onTopic(d, id) && onRecords(d, id)))
    .slice(0, c.maxClarifications)
    .flatMap((d) => {
      const carrying = (d.resolution_documents ?? []).flatMap((doc) => toSourceRef({ ...doc, neighbor_of: null }) ?? []);
      // only the carrying records support the line
      const records = carrying.slice(0, c.maxSourcesPerClaim);
      const text = plainText(d.resolution!).slice(0, c.maxClaimChars);
      if (records.length === 0 || !text) return [];
      const caption = plainText(d.caption ?? '').slice(0, c.maxLabelChars).trim();
      return [{ line: { dispute_id: d.id, status: d.status as Clarification['status'], ...(caption ? { caption } : {}), text }, records }];
    });
  for (const x of carried) sources.set(x.records[0]!.id, x.records[0]!);

  // at most maxSources sources in one response: later claims lose the extra ones (and drop when none is left)
  const kept: Claim[] = [];
  for (const claim of n.claims.filter((x) => used.has(x.id))) {
    const ids = claim.source_ids.filter((id) => sources.has(id) || sources.size < c.maxSources);
    for (const id of ids) {
      if (!sources.has(id) && sources.size < c.maxSources) sources.set(id, refs.get(id)!);
    }
    const source_ids = ids.filter((id) => sources.has(id));
    if (source_ids.length) kept.push({ ...claim, source_ids });
  }
  const clarifications: Clarification[] = carried.map(({ line, records }) => {
    const source_ids = records.flatMap((ref) => {
      if (!sources.has(ref.id) && sources.size >= c.maxSources) return [];
      sources.set(ref.id, ref);
      return [ref.id];
    });
    return { ...line, source_ids };
  });
  if (kept.length < used.size) {
    // re-run the shared pruning on the SHAPED blocks (with labels: the response rules), so nothing points at a dropped claim
    const again = normalizeResponse({ claims: kept, blocks }, new Set(sources.keys()));
    if (again.status === 'not_found') return notFound('insufficient');
    blocks = again.blocks;
    kept.splice(0, kept.length, ...again.claims);
  }
  if (blocks.length === 0 || kept.length === 0) return notFound('insufficient');

  const freeText = [
    ...kept.flatMap((x) => [x.text, x.qualifier ?? '']),
    ...blocks.flatMap((b) => {
      if (b.view === 'comparison') return [...b.props.subjects, ...(b.props.context ?? []), ...b.props.rows.map((r) => r.label)];
      if (b.view === 'value_list') return [b.props.label, ...b.props.items.map((i) => i.value)];
      if (b.view === 'disputes') return [b.props.topic];
      return [];
    }),
  ];
  return {
    answer: { status: 'ok', claims: kept, blocks, sources: [...sources.values()], ...(clarifications.length ? { clarifications } : {}) },
    nameFlag: nameFlag(freeText),
  };
};
