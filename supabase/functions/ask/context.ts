// The context of ONE model call, within the provider's input budget in TOKENS. Pure.
//
// What the model gets of a record (#37, owner decision 2026-12-07): EXACTLY what the site shows of it, the «коротко»
// summary prefix (sources.ts shownSummary; the one difference: `<` / `>` reach the model as `‹` / `›`, so a source
// cannot forge the block delimiters). Never the commenter's question, never text_clean: a claim must be checkable
// on the site. Retrieval still searches the full text; only the context of the call is the shown summary.
//
// Selection order (owner constraints, PR 11):
//   1. found records by search rank. A record with an empty summary is skipped (the site shows nothing that could back
//      a claim). The first record that does not fit ends this pass (no jumping over a better record to a worse one);
//   2. previous / next fragments, only for the top transcript hits, only while the budget allows;
//   (hidden and low_info records never arrive here; identical texts are already one entry).
import { aiConfig } from '../_shared/ai.config.ts';
import type { ContextDoc, ContextEntry } from './retrieval.ts';
import { shownSummary } from './sources.ts';

/** A conservative token estimate from characters: no tokenizer runs in the function. Calibrated per provider. */
export const estimateTokens = (text: string, charsPerToken: number): number => Math.ceil(text.length / charsPerToken);

/** Cut at a word boundary, marked with «…». */
export const excerpt = (text: string | null, max: number): string => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s\S*$/, '')}…`;
};

/** Source text can never close its own block or open a new one. */
const asData = (s: string): string => s.replace(/</g, '‹').replace(/>/g, '›');

/** The block of one record, or null when the site shows no summary for it (nothing the model could cite). */
export const renderEntry = (n: number, d: ContextDoc): string | null => {
  const summary = shownSummary(d);
  if (summary === null) return null;
  const attrs = [`n="${n}"`, `type="${d.doc_type}"`, `source="${asData(d.source_name).replace(/"/g, "'")}"`];
  if (d.date) attrs.push(`date="${d.date.slice(0, 7)}"`);
  if (d.neighbor_of !== null) attrs.push('role="neighbouring fragment"');
  return `<source ${attrs.join(' ')}>\nsummary: ${asData(summary)}\n</source>`;
};

export interface Assembled {
  /** The included entries; entry i is source number i + 1 in the prompt. */
  entries: ContextEntry[];
  text: string;
  tokens: number;
  cut: { found: number; foundIncluded: number; neighbours: number; neighboursIncluded: number; noSummary: number };
}

export const assemble = (context: readonly ContextEntry[], budgetTokens: number, charsPerToken: number): Assembled => {
  const cfg = aiConfig.ask.context;
  const entries: ContextEntry[] = [];
  const blocks: string[] = [];
  let used = 0;
  const noSummary = new Set<number>(); // record ids, so a neighbour of several hits counts once
  /** 'added' | 'empty' (no shown summary: skipped, the pass goes on) | 'full' (over the budget: the pass ends). */
  const add = (e: ContextEntry): 'added' | 'empty' | 'full' => {
    const block = renderEntry(entries.length + 1, e.doc);
    if (block === null) {
      noSummary.add(e.doc.id);
      return 'empty';
    }
    const cost = estimateTokens(`${block}\n`, charsPerToken);
    if (used + cost > budgetTokens) return 'full';
    used += cost;
    entries.push(e);
    blocks.push(block);
    return 'added';
  };

  const found = context.filter((e) => e.doc.neighbor_of === null);
  for (const e of found) if (add(e) === 'full') break;
  const foundIncluded = entries.length;

  const neighbours = context.filter((e) => e.doc.neighbor_of !== null);
  const top = entries.filter((e) => e.doc.doc_type === 'transcript').slice(0, cfg.neighbourTopHits);
  let neighboursIncluded = 0;
  for (const hit of top) {
    for (const n of neighbours) {
      if (!entries.includes(n) && n.doc.neighbor_of!.includes(hit.doc.id) && add(n) === 'added') neighboursIncluded++;
    }
  }

  return {
    entries,
    text: blocks.join('\n'),
    tokens: used,
    cut: { found: found.length, foundIncluded, neighbours: neighbours.length, neighboursIncluded, noSummary: noSummary.size },
  };
};
