// Known entities (varieties, rootstocks, products, terms) named in a question, found through the `synonyms` table. Pure.
// They are hints for the model (PR 11), never facts.

export interface SynonymRow {
  entity_type: string;
  canonical: string;
  variants: string[];
}

export interface EntityHint {
  type: string;
  name: string;
}

/** Lower case, everything that is not a letter or digit separates words (like the search SQL). */
const words = (s: string): string[] => s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Whole-word phrase matches, longest first at each position, without overlaps: «ВСЛ-2.2» is the rootstock ВСЛ-2.2 and
 * not also ВСЛ-2. Exact spellings only (typos are the business of the search itself).
 */
export const findEntities = (question: string, rows: readonly SynonymRow[], max: number): EntityHint[] => {
  const phrases = new Map<string, EntityHint[]>();
  let longest = 1;
  for (const r of rows) {
    if (typeof r?.canonical !== 'string' || typeof r.entity_type !== 'string' || !Array.isArray(r.variants)) continue;
    for (const v of [r.canonical, ...r.variants]) {
      if (typeof v !== 'string') continue;
      const w = words(v);
      if (w.length === 0) continue;
      longest = Math.max(longest, w.length);
      const key = w.join(' ');
      const list = phrases.get(key) ?? [];
      if (!list.some((e) => e.type === r.entity_type && e.name === r.canonical)) list.push({ type: r.entity_type, name: r.canonical });
      phrases.set(key, list);
    }
  }
  const q = words(question);
  const found = new Map<string, EntityHint>();
  for (let i = 0; i < q.length; ) {
    let step = 1;
    for (let n = Math.min(longest, q.length - i); n > 0; n--) {
      const hit = phrases.get(q.slice(i, i + n).join(' '));
      if (hit) {
        for (const e of hit) found.set(`${e.type}:${e.name}`, e);
        step = n;
        break;
      }
    }
    i += step;
  }
  return [...found.values()].slice(0, max);
};
