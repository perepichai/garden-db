// Usage: node scripts/pii-scan.ts <source_id>
// Phase A1: inventory of possible personal data in EVERY field that is public, indexed (FTS/trigram) or embedded.
// Reads data/<id>/prepared/*.jsonl and writes LOCAL review files (gitignored data/):
//   pii-review.csv        one row per (record, field, token): kind, short context, default action, ambiguity flag
//   pii-frequent.csv      capitalized tokens seen in many records (probably public/brand): the owner marks them
//   speaker-values.csv    every distinct `speaker` value with counts (to be normalized to roles)
// Console output contains COUNTS ONLY (never names).
// Detection is data-driven: a capitalized word is a name CANDIDATE only if its lower-case form is (almost) never used
// elsewhere in the corpus, and it is not variety/rootstock/product/term vocabulary, a place, an organisation or the
// channel's own handle. Plus initials, nicknames with digits, e-mails, profile links, @handles, and phone numbers
// WITH separators.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sourceId = process.argv[2];
if (!sourceId) { console.error('Usage: node scripts/pii-scan.ts <source_id>'); process.exit(1); }
const root = resolve(import.meta.dirname, '..');
const prepared = join(root, 'data', sourceId, 'prepared');
const config = (await import(pathToFileURL(join(root, 'sources', `${sourceId}.config.ts`)).href)).default;
const allow = await import(pathToFileURL(join(root, 'sources', 'vocab', 'pii-allow.ts')).href);
const readJsonl = (f: string): any[] => readFileSync(join(prepared, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const docs = readJsonl('documents.jsonl');
const videos = readJsonl('videos.jsonl');
const synonyms: { canonical: string; variants: string[] }[] = JSON.parse(readFileSync(join(prepared, 'synonyms.json'), 'utf8'));

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
// optional LOCAL list of public persons the owner has approved to keep (one name part per line); never committed
const publicPeoplePath = join(prepared, '..', 'pii-public-people.txt');
const publicPeople = new Set<string>(existsSync(publicPeoplePath) ? readFileSync(publicPeoplePath, 'utf8').split(/\r?\n/).map((x) => norm(x.trim())).filter(Boolean) : []);

// ---- vocabulary that is NOT a private person ------------------------------------------------
const protect = new Set<string>();
for (const s of synonyms) for (const v of [s.canonical, ...s.variants]) for (const w of norm(v).split(/[^\p{L}\p{N}]+/u)) if (w.length >= 3) protect.add(w);
for (const h of config.anonymize.ownHandles as string[]) for (const w of norm(h).split(/[^\p{L}\p{N}]+/u)) if (w.length >= 3) protect.add(w);
const startsWithAny = (w: string, stems: string[]) => stems.some((s) => w.startsWith(s));
const withRules = process.argv.includes('--rules');
const rulesFile = join(prepared, '..', 'pii-rules.json');
const rules = withRules && existsSync(rulesFile) ? JSON.parse(readFileSync(rulesFile, 'utf8')) : { publicTokens: [], privateNames: [] };
const pubTok: string[] = rules.publicTokens.map(norm);
const isPubTok = (w: string) => pubTok.some((p) => w === p || (w.startsWith(p) && w.length - p.length <= (p.length <= 4 ? 2 : 3)));
const isKnownNonPrivate = (w: string) => protect.has(w) || startsWithAny(w, allow.placeStems) || startsWithAny(w, allow.orgAndBrandStems) || publicPeople.has(w) ||
  (withRules && (startsWithAny(w, allow.notNameStems) || isPubTok(w)));

// ---- what is scanned -------------------------------------------------------------------------
type Item = { record: string; sdi: string; field: string; text: string };
const items: Item[] = [];
for (const d of docs) {
  const rec = `${d.doc_type[0]}${d.legacy_no}`;
  for (const f of ['question', 'text_clean', 'key_facts', 'context', 'speaker'] as const) if (d[f]) items.push({ record: rec, sdi: d.source_doc_id, field: f, text: d[f] });
  for (const f of ['terms', 'varieties', 'rootstocks', 'varieties_derived', 'rootstocks_derived'] as const) for (const t of d[f] ?? []) items.push({ record: rec, sdi: d.source_doc_id, field: f, text: t });
}
for (const v of videos) items.push({ record: `v${v.source_media_id}`, sdi: v.source_media_id, field: 'video_title', text: v.title ?? '' });

// ---- corpus statistics for the "is this word ever used in lower case?" test ---------------------
const WORD = /\p{L}[\p{L}'’-]*/gu;
const lowerFreq = new Map<string, number>();
const corpusTexts = [...items.map((i) => i.text), ...docs.map((d) => d.text_original ?? '')];
for (const t of corpusTexts) for (const m of t.matchAll(WORD)) if (/^\p{Ll}/u.test(m[0])) { const k = norm(m[0]); lowerFreq.set(k, (lowerFreq.get(k) ?? 0) + 1); }
const prefixFreq = new Map<string, number>();
for (const [w, n] of lowerFreq) if (w.length >= 6) prefixFreq.set(w.slice(0, 5), (prefixFreq.get(w.slice(0, 5)) ?? 0) + n);
const protectStems = [...protect].filter((w) => w.length >= 4).map((w) => w.slice(0, Math.max(4, w.length - 1)));
const isCommonWord = (w: string) => {
  const n = norm(w);
  if ((lowerFreq.get(n) ?? 0) >= 2) return true;                                   // used in lower case elsewhere
  if (n.length >= 6 && (prefixFreq.get(n.slice(0, 5)) ?? 0) >= 3) return true;    // an inflection of a common word
  return protectStems.some((st) => n.startsWith(st));                              // an inflection of a variety/term/product word
};
// ALL-CAPS tokens are abbreviations (UFO, KGB, ВСЛ): skipped; letters+digits tech codes: skipped
const given: string[] = (allow.givenNames ?? []).map(norm);
const isGiven = (n: string) => given.some((g) => n === g || (n.startsWith(g) && n.length - g.length <= 2));
const isCandidate = (w: string) => /^\p{Lu}\p{Ll}{2,}/u.test(w) && !isKnownNonPrivate(norm(w)) && (isGiven(norm(w)) || !isCommonWord(w));

// ---- detectors --------------------------------------------------------------------------------
type Row = { record: string; sdi: string; field: string; kind: string; token: string; context: string; action: string; ambiguous: string; note: string; priority: number };
const rows = new Map<string, Row & { count: number }>();
const ctx = (t: string, i: number, len: number) => t.slice(Math.max(0, i - 45), i + len + 45).replace(/\s+/g, ' ');
function add(it: Item, kind: string, token: string, idx: number, action: string, ambiguous: boolean, note = '', priority = 1) {
  const key = `${it.record}|${it.field}|${kind}|${token.toLowerCase()}`;
  const ex = rows.get(key);
  if (ex) { ex.count++; return; }
  rows.set(key, { record: it.record, sdi: it.sdi, field: it.field, kind, token, context: ctx(it.text, idx, token.length), action, ambiguous: ambiguous ? 'Y' : 'N', note, priority, count: 1 });
}
const tokenDocs = new Map<string, Set<string>>(); // single-token candidate -> records (for the frequency split)

for (const it of items) {
  const t = it.text;
  if (it.field === 'speaker') continue; // handled separately (roles)
  // name candidates: runs of consecutive candidate words separated by one space
  const words = [...t.matchAll(WORD)];
  for (let i = 0; i < words.length; i++) {
    if (!isCandidate(words[i][0])) continue;
    let j = i;
    while (j + 1 < words.length && isCandidate(words[j + 1][0]) && t.slice(words[j].index! + words[j][0].length, words[j + 1].index!) === ' ') j++;
    const token = t.slice(words[i].index!, words[j].index! + words[j][0].length);
    if (j > i) add(it, 'name_pair', token, words[i].index!, 'redact', false, '', 1);
    else {
      const k = norm(token);
      (tokenDocs.get(k) ?? tokenDocs.set(k, new Set()).get(k)!).add(it.record);
      // direct address: at the very start of the text or right after a greeting / «коллега» / «уважаемый», or followed by ! , :
      const before = t.slice(Math.max(0, words[i].index! - 24), words[i].index!).toLowerCase();
      const after = t.slice(words[i].index! + token.length, words[i].index! + token.length + 2);
      const address = words[i].index! <= 2 || /(здравствуй|добрый|доброго|привет|вітаю|коллега|колега|уважаем|шановн|господин|пане?|друг)W*$/u.test(before) || /^[!,:]/.test(after);
      const shortTag = it.field === 'terms' || it.field === 'video_title'; // a tag/title is not running text: every word is a "text start"
      add(it, 'name_single', token, words[i].index!, 'ambiguous', true, address && !shortTag ? 'used as direct address' : '', address && !shortTag ? 1 : 2);
    }
    i = j;
  }
  // initials: "А. В." / "Иванов И. И." / "И. Иванов"
  for (const m of t.matchAll(/(?<![\p{L}])\p{Lu}\.\s?\p{Lu}\.(?:\s?\p{Lu}\p{Ll}{2,})?|(?<![\p{L}])\p{Lu}\p{Ll}{2,}\s\p{Lu}\.(?:\s?\p{Lu}\.)?/gu)) {
    const surname = m[0].match(/\p{Lu}\p{Ll}{2,}/u)?.[0];
    const known = surname && isKnownNonPrivate(norm(surname));
    add(it, 'initials', m[0], m.index!, known ? 'keep' : 'redact', !!known, known ? 'known/brand/author?' : '');
  }
  // nicknames with digits or underscores ("ivan85", "user_name")
  for (const m of t.matchAll(/(?<![\p{L}\d])\p{L}{3,}[_.-]?\d{2,}(?![\p{L}\d])|(?<![\p{L}\d])\p{L}{2,}_\p{L}{2,}(?![\p{L}\d])/gu)) {
    const w = norm(m[0]).replace(/[^\p{L}\p{N}]/gu, '');
    if (protect.has(norm(m[0])) || protect.has(w) || /^(sms|vsl|gisela|colt|early|gf|mm|kg|cm)/i.test(w)) continue;
    add(it, 'nickname_digits', m[0], m.index!, 'redact', true, 'could be a product/code', 1);
  }
  // private names from the owner's local rules (must be 0 after the rules)
  if (withRules) for (const w of t.matchAll(WORD)) {
    const hit = rules.privateNames.find((p: { stem: string; notIn?: string[] }) => !p.notIn?.includes(it.sdi) &&
      norm(w[0]).startsWith(norm(p.stem)) && norm(w[0]).length - norm(p.stem).length <= 3);
    if (hit) add(it, 'private_name_left', '[private]', w.index!, 'redact', false);
  }
  // contacts
  for (const m of t.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) add(it, 'email', m[0], m.index!, 'redact', false);
  for (const m of t.matchAll(/(?<![\w])@[\p{L}\p{N}_.-]+/gu)) {
    if (!(config.anonymize.ownHandles as string[]).map(norm).includes(norm(m[0]).replace(/[.\-]+$/, ''))) add(it, 'handle', m[0], m.index!, 'redact', false);
  }
  for (const m of t.matchAll(/(?:instagram|facebook|t\.me|vk\.com|ok\.ru|youtube\.com\/(?:@|channel|user)|tiktok)\S*/gi)) add(it, 'profile_link', m[0], m.index!, 'redact', true);
  // phone numbers WITH separators: >= 9 digits across groups joined by space/dash/dot/brackets, or +38 / 0XX forms
  for (const m of t.matchAll(/(?<![\d])(?:\+?\d{1,3}[\s\-.()]*)?(?:\(?\d{2,4}\)?[\s\-.]*){2,5}\d{2,4}(?![\d])/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 14) continue;
    const dateLike = /^\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}$/.test(m[0].trim());
    const rangeLike = /^\d{1,5}\s*[–-]\s*\d{1,5}$/.test(m[0].trim());
    if (dateLike || rangeLike) continue;
    const strong = digits.length >= 9 || /^\+?(38)?0\d{2}/.test(m[0].trim());
    add(it, strong ? 'phone' : 'phone?', m[0].trim(), m.index!, strong ? 'redact' : 'ambiguous', !strong, strong ? 'check: the nursery\'s own business number?' : 'digits only, may be a price or size');
  }
}

// ---- split single-token candidates by frequency ---------------------------------------------------
const FREQUENT = 3;
const tokenRecords = new Map<string, { kind: string; recs: Set<string>; ex: Row }>();
for (const r of rows.values()) {
  if (r.kind !== 'name_single' && r.kind !== 'name_pair') continue;
  const k = r.kind + '|' + norm(r.token);
  const e = tokenRecords.get(k) ?? { kind: r.kind, recs: new Set<string>(), ex: r };
  e.recs.add(r.record); tokenRecords.set(k, e);
}
const frequent = new Map<string, { kind: string; n: number; ex: Row }>();
for (const [k, e] of tokenRecords) if (e.recs.size >= FREQUENT) frequent.set(k, { kind: e.kind, n: e.recs.size, ex: e.ex });
const out = [...rows.values()].filter((r) => !((r.kind === 'name_single' || r.kind === 'name_pair') && frequent.has(r.kind + '|' + norm(r.token))));

const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
out.sort((a, b) => a.priority - b.priority || a.kind.localeCompare(b.kind) || a.record.localeCompare(b.record, 'en', { numeric: true }));
writeFileSync(join(prepared, 'pii-review.csv'), '﻿' + ['n,priority,record,source_doc_id,field,kind,token,count,context,default_action,ambiguous,note',
  ...out.map((r, i) => [i + 1, 'P' + r.priority, r.record, q(r.sdi), r.field, r.kind, q(r.token), r.count, q(r.context), r.action, r.ambiguous, q(r.note)].join(','))].join('\n') + '\n');
writeFileSync(join(prepared, 'pii-frequent.csv'), '﻿' + ['token_lowercase,kind,records,example_record,example_field,example_context,owner_decision(public/brand/private)', ...[...frequent].sort((a, b) => b[1].n - a[1].n).map(([k, v]) => `${q(k.split('|')[1])},${v.kind},${v.n},${v.ex.record},${v.ex.field},${q(v.ex.context)},`)].join('\n') + '\n');
const speakers = new Map<string, number>();
for (const d of docs) speakers.set(d.speaker ?? '(none)', (speakers.get(d.speaker ?? '(none)') ?? 0) + 1);
writeFileSync(join(prepared, 'speaker-values.csv'), '﻿' + ['speaker_value,records,proposed_role', ...[...speakers].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${q(k)},${n},`)].join('\n') + '\n');

// ---- console summary: COUNTS ONLY --------------------------------------------------------------------
const by = (f: (r: Row) => string) => { const m: Record<string, number> = {}; out.forEach((r) => (m[f(r)] = (m[f(r)] ?? 0) + 1)); return m; };
console.log(`items scanned: ${items.length} (documents ${docs.length}, videos ${videos.length}) | vocabulary words protected: ${protect.size}`);
console.log('review rows:', out.length, '| by kind:', JSON.stringify(by((r) => r.kind)));
console.log('by field:', JSON.stringify(by((r) => r.field)));
console.log('by priority:', JSON.stringify(by((r) => 'P' + r.priority)));
console.log('by default action:', JSON.stringify(by((r) => r.action)), '| ambiguous:', out.filter((r) => r.ambiguous === 'Y').length);
console.log('frequent tokens (>= 3 records) grouped in pii-frequent.csv:', frequent.size, JSON.stringify([...frequent.values()].reduce((m: any, v) => ((m[v.kind] = (m[v.kind] ?? 0) + 1), m), {})), '| distinct speaker values:', speakers.size);
// oracle: records named by the independent review
const named: [string, string[], string[]][] = [
  ['key_facts', ['739', '643', '384', '513', '362'], ['key_facts']],
  ['text_clean/context', ['262', '263', '273', '578', '690', '786', '788', '791', '796', '812'], ['text_clean', 'context', 'question']],
];
for (const [label, nos, fields] of named) {
  const inReview = (n: string) => out.filter((r) => r.record.slice(1) === n && fields.includes(r.field)).length;
  const inFrequent = (n: string) => [...rows.values()].filter((r) => r.record.slice(1) === n && fields.includes(r.field) && (r.kind === 'name_single' || r.kind === 'name_pair') && frequent.has(r.kind + '|' + norm(r.token))).length;
  const cov = nos.map((n) => `${n}:${inReview(n)}+${inFrequent(n)}f`);
  console.log(`review-named records (${label}) -> rows in pii-review.csv + 'f' = tokens grouped in pii-frequent.csv: ${cov.join(' ')}`);
}
