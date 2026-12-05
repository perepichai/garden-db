// Shared helpers for import adapters. No source-specific logic here.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import { overlaps, phrases, type Range } from './protect.ts';

export type Row = Record<string, string>;

export interface ColumnCheck {
  file: string;
  missing: string[]; // expected by config, absent in file
  unknown: string[]; // present in file, not in config
}

/** Spreadsheet exports may prefix cells with an apostrophe: strip one leading apostrophe. */
export const stripApostrophe = (s: string): string => (s.startsWith("'") ? s.slice(1) : s);

/**
 * Read a CSV, map headers to English field names per config, report unknown/missing columns.
 * Columns mapped to `null` are known but dropped (personal data) and never appear in the output.
 */
export function readCsv(
  path: string,
  mapping: Record<string, string | null>,
): { rows: Row[]; check: ColumnCheck; dropped: Row[] } {
  const raw: Record<string, string>[] = parse(readFileSync(path, 'utf8'), {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
  });
  const headers = raw.length ? Object.keys(raw[0]) : [];
  const resolve = (header: string): { found: boolean; field: string | null } => {
    if (header in mapping) return { found: true, field: mapping[header] };
    for (const key of Object.keys(mapping)) {
      if (key.startsWith('prefix:') && header.startsWith(key.slice(7))) return { found: true, field: mapping[key] };
    }
    return { found: false, field: null };
  };
  const unknown = headers.filter((h) => !resolve(h).found);
  const missing = Object.keys(mapping).filter((k) =>
    k.startsWith('prefix:') ? !headers.some((h) => h.startsWith(k.slice(7))) : !headers.includes(k),
  );
  const rows: Row[] = [];
  const dropped: Row[] = []; // kept in memory ONLY for the leak check; never written to disk
  for (const r of raw) {
    const out: Row = {};
    const drop: Row = {};
    for (const h of headers) {
      const { found, field } = resolve(h);
      const val = stripApostrophe((r[h] ?? '').trim());
      if (!found) continue;
      if (field === null) drop[h] = val;
      else out[field] = val;
    }
    rows.push(out);
    dropped.push(drop);
  }
  return { rows, check: { file: path, missing, unknown }, dropped };
}

/** Markdown link `[text](url)` -> parts. Plain URL is accepted too. */
export function parseMdLink(cell: string): { text: string; url: string } | null {
  const m = cell.match(/\[([^\]]*)\]\((https?:[^)\s]+)\)/);
  if (m) return { text: m[1], url: m[2] };
  const u = cell.match(/^https?:\/\/\S+$/);
  return u ? { text: '', url: u[0] } : null;
}

export const youtubeId = (url: string | undefined): string | null =>
  url?.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/)?.[1] ?? null;

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export const splitList = (s: string): string[] =>
  s.split(/[;,]/).map((x) => x.trim()).filter(Boolean);

export const uniq = <T>(a: T[]): T[] => [...new Set(a)];

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 's', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sh',
  ъ: '', ы: 'i', ь: '', э: 'e', ю: 'u', я: 'a', і: 'i', ї: 'i', є: 'e', ґ: 'g',
  // Latin side folded the same way (y->i, w->v, z->s, c->k) so Cyrillic and Latin spellings meet
  y: 'i', w: 'v', z: 's', c: 'k',
};

/**
 * Spelling key: lower-case, e/yo, no spaces/hyphens/punctuation, Cyrillic transliterated to Latin,
 * doubled letters collapsed. Two strings with the same key are spellings of the same name.
 */
export const spellingKey = (s: string): string =>
  s.toLowerCase().replace(/\s*\([^)]*\)/g, '').replace(/[′'’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, '')
    .split('').map((c) => TRANSLIT[c] ?? c).join('').replace(/(.)\1+/g, '$1');

/**
 * A synonym group is a PURE SPELLING group when every variant (and the canonical name) has the same
 * spellingKey: only transliteration, case, hyphens/spaces, ё/е and ru/uk spelling differ.
 * Groups that join different names (or carry a "confirm"/"DECIDE" note) are never pure.
 */
export function isPureSpellingGroup(p: { canonical: string; variants: string[]; note?: string }): boolean {
  if (p.note && /confirm|decide/i.test(p.note)) return false;
  const keys = new Set([p.canonical, ...p.variants].map(spellingKey).filter(Boolean));
  return keys.size === 1;
}

/** Anonymize @mentions: leading addressing is removed, other mentions replaced. Own handles stay. */
export function anonymize(text: string, ownHandles: readonly string[], replacement: string): string {
  const own = new Set(ownHandles.map((h) => h.toLowerCase()));
  const mention = /@[\p{L}\p{N}_.\-]+/gu;
  let out = text.replace(/^\s*@[\p{L}\p{N}_.\-]+\s*[,.!:;\-–—]*\s*/u, (m) =>
    own.has(m.trim().replace(/[,.!:;\-–—]+$/u, '').toLowerCase()) ? m : '',
  );
  out = out.replace(mention, (m) => (own.has(m.replace(/[.\-]+$/u, '').toLowerCase()) ? m : replacement));
  return out;
}

/** Light cleanup for search text: service notes out, whitespace and punctuation spacing normalized. */
export function cleanText(text: string, removePatterns: readonly string[]): string {
  let out = text;
  for (const p of removePatterns) out = out.replace(new RegExp(p, 'giu'), '');
  return out
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const normName = (s: string): string => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}]/gu, '');

/**
 * Name-like parts of a YouTube handle ("@ИванПетренко-x7k" -> ["иван", "петренко"], a made-up example). Used ONLY in memory to find
 * where the channel author addressed the asker by name; the handle itself is never stored.
 */
export function handleNameTokens(handle: string): string[] {
  const segments = handle.replace(/^@/, '').split(/[-_.]/).filter((s) => s && !/\d/.test(s) && s.length >= 4);
  const parts = segments.flatMap((s) => s.match(/\p{Lu}\p{Ll}+|\p{Ll}{4,}|\p{Lu}{4,}/gu) ?? []);
  return uniq(parts.map(normName).filter((t) => t.length >= 4));
}

export interface NameScrub { text: string; opening: boolean; mid: number }

/**
 * Removes the asker's NAME from reply text (the author often opens with «Имя Фамилия!»):
 *  - an opening phrase of 1-3 words made only of the asker's name parts is dropped with its punctuation;
 *  - other capitalized words that start with one of those name parts become `replacement`.
 * Words listed in `protect` (variety/rootstock/term names) are never touched, nor, in mid text, a protected phrase of two
 * or more words. A single protected word does not shelter a name known to be the asker's.
 */
export function scrubAskerName(
  text: string, tokens: string[], protect: ReadonlySet<string>, replacement: string,
  protectedRanges: (text: string) => Range[] = () => [],
): NameScrub {
  if (!tokens.length) return { text, opening: false, mid: 0 };
  const stems = tokens.map((t) => t.slice(0, Math.max(4, t.length - 1)));
  const isName = (w: string) => {
    const n = normName(w);
    return n.length >= 3 && !protect.has(n) && stems.some((s) => n.startsWith(s) || (n.length >= 4 && s.startsWith(n)));
  };
  let out = text;
  let opening = false;
  const m = out.match(/^\s*([\p{L}'’-]+(?:\s+[\p{L}'’-]+){0,2})\s*[!?.,:;—–-]+\s*/u);
  if (m && m[1].split(/\s+/).every(isName)) { out = out.slice(m[0].length); opening = true; }
  let mid = 0;
  const shielded = phrases(protectedRanges(out));
  out = out.replace(/\p{L}[\p{L}'’-]*/gu, (w: string, at: number) =>
    (/^\p{Lu}/u.test(w) && isName(w) && !overlaps(shielded, at, at + w.length) ? (mid++, replacement) : w));
  return { text: out, opening, mid };
}

/** Clock text -> seconds. Sheets read "mm:ss" as "hh:mm:ss" (e.g. "01:23:00" is really 1:23). */
export function parseClock(s: string): number | null {
  const p = s.split(':').map((x) => Number(x));
  if (p.some((x) => !Number.isFinite(x)) || p.length < 2 || p.length > 3) return null;
  if (p.length === 2) return p[0] * 60 + p[1];
  return p[2] === 0 ? p[0] * 60 + p[1] : p[0] * 3600 + p[1] * 60 + p[2];
}
