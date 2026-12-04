// The context of ONE model call, within the provider's input budget in TOKENS. Pure.
//
// Selection order (owner constraints, PR 11):
//   1. found records by search rank; of each: the summary line and a capped excerpt of the text, never the full text.
//      The first record that does not fit ends this pass (no jumping over a better record to a worse one);
//   2. previous / next fragments, only for the top transcript hits, only while the budget allows;
//   (hidden and low_info records never arrive here; identical texts are already one entry).
import { aiConfig } from '../_shared/ai.config.ts';
import type { ContextDoc, ContextEntry } from './retrieval.ts';

/** A conservative token estimate from characters: no tokenizer runs in the function. Calibrated per provider. */
export const estimateTokens = (text: string, charsPerToken: number): number => Math.ceil(text.length / charsPerToken);

/** Cut at a word boundary, marked with «…». */
export const excerpt = (text: string | null, max: number): string => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s\S*$/, '')}…`;
};

/** Source text can never close its own block or open a new one. */
const asData = (s: string): string => s.replace(/</g, '‹').replace(/>/g, '›');

export const renderEntry = (n: number, d: ContextDoc): string => {
  const cfg = aiConfig.ask.context;
  const attrs = [`n="${n}"`, `type="${d.doc_type}"`, `source="${asData(d.source_name).replace(/"/g, "'")}"`];
  if (d.date) attrs.push(`date="${d.date.slice(0, 7)}"`);
  if (d.neighbor_of !== null) attrs.push('role="neighbouring fragment"');
  const lines = [
    ['summary', excerpt(d.key_facts, cfg.summaryChars)],
    ['question', excerpt(d.question, cfg.questionChars)],
    ['text', excerpt(d.text_clean, cfg.excerptChars)],
  ]
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}: ${asData(v!)}`);
  return `<source ${attrs.join(' ')}>\n${lines.join('\n')}\n</source>`;
};

export interface Assembled {
  /** The included entries; entry i is source number i + 1 in the prompt. */
  entries: ContextEntry[];
  text: string;
  tokens: number;
  cut: { found: number; foundIncluded: number; neighbours: number; neighboursIncluded: number; excerptsCut: number };
}

export const assemble = (context: readonly ContextEntry[], budgetTokens: number, charsPerToken: number): Assembled => {
  const cfg = aiConfig.ask.context;
  const entries: ContextEntry[] = [];
  const blocks: string[] = [];
  let used = 0;
  const add = (e: ContextEntry): boolean => {
    const block = renderEntry(entries.length + 1, e.doc);
    const cost = estimateTokens(`${block}\n`, charsPerToken);
    if (used + cost > budgetTokens) return false;
    used += cost;
    entries.push(e);
    blocks.push(block);
    return true;
  };

  const found = context.filter((e) => e.doc.neighbor_of === null);
  for (const e of found) if (!add(e)) break;
  const foundIncluded = entries.length;

  const neighbours = context.filter((e) => e.doc.neighbor_of !== null);
  const top = entries.filter((e) => e.doc.doc_type === 'transcript').slice(0, cfg.neighbourTopHits);
  let neighboursIncluded = 0;
  for (const hit of top) {
    for (const n of neighbours) {
      if (!entries.includes(n) && n.doc.neighbor_of!.includes(hit.doc.id) && add(n)) neighboursIncluded++;
    }
  }

  return {
    entries,
    text: blocks.join('\n'),
    tokens: used,
    cut: {
      found: found.length,
      foundIncluded,
      neighbours: neighbours.length,
      neighboursIncluded,
      excerptsCut: entries.filter((e) => e.doc.text_clean.replace(/\s+/g, ' ').trim().length > cfg.excerptChars).length,
    },
  };
};
