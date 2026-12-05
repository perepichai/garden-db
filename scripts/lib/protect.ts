// Phrases that are never personal names: vocabulary spellings (varieties, rootstocks, products, terms) and the public
// persons of the owner's rules. The name rules look these up BEFORE replacing anything.
// Matching is by whole words: Latin words exactly, Cyrillic words with a closed list of case endings. A prefix match
// would not do: «Гала» (a variety) must not shelter «Галина» (a person).

export type Range = [start: number, end: number, words?: number];

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
const ENDINGS = new Set([
  '', 'а', 'я', 'у', 'ю', 'ы', 'и', 'і', 'ї', 'е', 'є', 'о', 'ь', 'й',
  'ом', 'ем', 'ой', 'ей', 'ою', 'ею', 'єю', 'ам', 'ям', 'ами', 'ями', 'ах', 'ях',
  'ый', 'ий', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ого', 'его', 'ому', 'ему', 'ым', 'им', 'ую', 'юю', 'ыми', 'ими',
]);

interface Pattern { exact: string; stem: string | null }

const pattern = (word: string): Pattern => {
  const exact = norm(word);
  if (!/\p{Script=Cyrillic}/u.test(exact)) return { exact, stem: null };
  const stem = exact.replace(/(ый|ий|ая|ое|ые|ие|[аяоеьйыиі])$/u, '');
  return { exact, stem: stem.length >= 3 ? stem : null };
};

// A stem of 3 letters is too short to take endings on its own («Гала» would shelter «Галя»): only inside a longer phrase.
const matches = (p: Pattern, w: string, alone: boolean) =>
  w === p.exact || (p.stem !== null && (!alone || p.stem.length >= 4) && w.startsWith(p.stem) && ENDINGS.has(w.slice(p.stem.length)));

export function buildProtector(phrases: Iterable<string>) {
  const list: Pattern[][] = [];
  const seen = new Set<string>();
  for (const phrase of phrases) {
    const words = [...phrase.matchAll(WORD)].map((m) => m[0]);
    const letters = words.join('').replace(/[^\p{L}]/gu, '').length;
    if (letters < 3) continue;
    const key = words.map(norm).join(' ');
    if (!seen.has(key)) { seen.add(key); list.push(words.map(pattern)); }
  }

  /** Ranges of `text` covered by a protected phrase, with its word count (words joined by spaces or hyphens; a dot only after an initial). */
  return function ranges(text: string): Range[] {
    const words = [...text.matchAll(WORD)].map((m) => ({ n: norm(m[0]), s: m.index!, e: m.index! + m[0].length }));
    const out: Range[] = [];
    for (let i = 0; i < words.length; i++) {
      for (const p of list) {
        if (i + p.length > words.length) continue;
        const ok = p.every((part, k) =>
          matches(part, words[i + k].n, p.length === 1) &&
          (k === 0 || (words[i + k - 1].n.length === 1 ? /^[\s.]{0,3}$/u : /^[\s\-–]{1,3}$/u).test(text.slice(words[i + k - 1].e, words[i + k].s))));
        if (ok) out.push([words[i].s, words[i + p.length - 1].e, p.length]);
      }
    }
    return out;
  };
}

export const overlaps = (ranges: readonly Range[], s: number, e: number) => ranges.some(([a, b]) => a < e && b > s);

/** Only the phrases of two or more words: a single word is too weak to outweigh evidence that a person is meant. */
export const phrases = (ranges: readonly Range[]) => ranges.filter((r) => (r[2] ?? 1) >= 2);

/** A given name up to a 2-letter inflection (`names` already lower-cased, ё->е). */
export const givenNameTest = (names: readonly string[]) => (word: string) => {
  const n = norm(word);
  return names.some((g) => n === g || (n.startsWith(g) && n.length - g.length <= 2));
};

/** Single protected words one of which is a given name: side by side they read as a person's full name. */
export const personAmong = (hits: readonly Range[], text: string, isGivenName: (w: string) => boolean) =>
  hits.length > 1 && hits.every((h) => (h[2] ?? 1) === 1) && hits.some(([a, b]) => isGivenName(text.slice(a, b)));

/** The whole phrase at [at, at + length) is protected: nothing in it is left outside the ranges. */
export const isShielded = (ranges: readonly Range[], text: string, at: number, length: number) =>
  outside(ranges, text, at, at + length).length === 0;

/** The parts of [s, e) outside every range, trimmed to their letters; parts without a word of 2+ letters are dropped. */
export function outside(ranges: readonly Range[], text: string, s: number, e: number): Range[] {
  let parts: Range[] = [[s, e]];
  for (const [a, b] of ranges) {
    parts = parts.flatMap(([x, y]): Range[] => {
      if (b <= x || a >= y) return [[x, y]];
      const left: Range[] = a > x ? [[x, a]] : [];
      const right: Range[] = b < y ? [[b, y]] : [];
      return [...left, ...right];
    });
  }
  return parts.flatMap(([x, y]): Range[] => {
    const m = /\p{L}{2,}(?:.*\p{L})?/su.exec(text.slice(x, y));
    return m ? [[x + m.index, x + m.index + m[0].length]] : [];
  });
}
