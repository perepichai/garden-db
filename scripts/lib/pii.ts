// Rule-based removal of personal data from scrubbed text (Phase A2). Used by the import adapter, so every re-import
// keeps the redactions. Owner rules (Phase A1 review):
//   a) public persons (channel author, cited public experts) + all vocabulary are NEVER redacted: protected phrases
//      (./protect.ts) are cut out of every name finding; contacts, handles and the owner's private names are not;
//   b) auto-redact: capitalized name PAIRS not in the allowlist/vocab; single capitalized words in ADDRESS position
//      (text/sentence start, text end, or followed by "!" / ",") not in the allowlist/vocab; initials next to a
//      redacted name or with an unknown surname; strong phone numbers; e-mails; foreign @handles; profile links;
//      private names from the local rules file (anywhere, or only as a form of address when flagged);
//   c) nicknames with digits/underscores are treated as product/variety codes unless in address position or after "@";
//   d) other single capitalized words (places, brands, inflected varieties...) are KEPT;
//   e) anything the rules cannot decide is logged as a LEFTOVER for the owner (undecided initials, doubtful phones,
//      redacted pairs that recur across records and may be public experts).
// No personal name is ever written by this module into a committed file: rules come from data/<id>/pii-rules.json.

import { findPhones } from './phones.ts';
import { givenNameTest, outside, overlaps, personAmong, phrases, type Range } from './protect.ts';

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
// a hyphen belongs to a word only BETWEEN letters ("Иванов-Петров"), never trailing ("Иван-", "Иван--")
const WORD = /\p{L}[\p{L}'’]*(?:-\p{L}[\p{L}'’]*)*/gu;

export interface PiiRules {
  publicTokens: string[];
  publicPersons?: string[]; // FULL names (2+ words) of public persons, in every script they appear in
  publicSurnames?: string[]; // surnames the owner made public that stand alone in the data
  publicPairs?: string[]; // exact pairs to keep ("сен сей")
  publicInitials?: string[]; // letters only, lower case ("ав")
  privatePairs?: string[]; // pairs the owner confirmed as private (redacted; not flagged as "public expert?")
  /** `notIn`: ids (source_doc_id) of records where this word is not that person (a brand spelled the same way). */
  privateNames: { stem: string; onlyAddress?: boolean; notIn?: string[] }[];
}
export interface PiiOptions {
  texts: string[]; // the whole corpus (all fields): statistics for the "is this a common word?" test
  protect: ReadonlySet<string>; // variety / rootstock / product / term words and the channel's own handles
  placeStems: string[];
  orgStems: string[];
  notNameStems: string[];
  givenNames: string[];
  knownInitials: string[];
  ownHandles: string[];
  rules: PiiRules;
  namePlaceholder: string;
  contactPlaceholder: string;
  /** Words (lower case, ё->е) the owner's audit shows are not names in THIS record (record key as passed to scrub). */
  notNames?: ReadonlyMap<string, ReadonlySet<string>>;
  protectedRanges?: (text: string) => Range[]; // vocabulary phrases and public persons
  /** Record key -> private-name stems that do not apply there (resolved from `notIn`). */
  privateExempt?: ReadonlyMap<string, ReadonlySet<string>>;
}
export interface Leftover { record: string; field: string; kind: string; token: string; context: string; reason: string }
export interface PiiLog {
  redacted: Record<string, number>; // by kind
  redactedTokens: Set<string>; // normalized tokens that were removed (for the oracle check)
  leftovers: Leftover[];
  keptOpeners: Leftover[]; // rare capitalized sentence openers kept as ordinary words (optional audit list)
  shielded: Leftover[]; // name findings a protected phrase suppressed or trimmed (audit list for the owner)
  pairRecords: Map<string, { records: Set<string>; first: Leftover }>; // redacted pairs, to flag recurring ones
}
export const newPiiLog = (): PiiLog => ({ redacted: {}, redactedTokens: new Set(), leftovers: [], keptOpeners: [], shielded: [], pairRecords: new Map() });

interface Span { s: number; e: number; rep: string; kind: string; token: string }
const SHIELDABLE = ['name_pair', 'name_single_address', 'name_single_start', 'nickname', 'initials'];
// words that say the next word is a thing, and forms of address that say it is a person
const THING_CUE = /(?<!\p{L})(сорт\p{L}*|подво\p{L}*|подщеп\p{L}*|п[іi]дщеп\p{L}*|препарат\p{L}*|фунгицид\p{L}*|инсектицид\p{L}*|клон\p{L}*)(\s*,?\s+(як|как|не))?\s*[:«"“—–-]?\s*$/iu;
const LIST_JOINT = /^(\s*,\s*|\s+(и|і|та)\s+)$/u;
const GREETING = /(?<!\p{L})(здравствуй\p{L}*|добр\p{L}+(\s+(день|вечер|вечір|утро|ранок|дня|вечора|ранку))?|привет\p{L}*|вітаю|спасибо|дякую|коллега|колега|уважаем\p{L}*|шановн\p{L}*|дорог\p{L}+|господин\p{L}*|пане?|друг)[\s,!.:—–-]*$/iu;

export function buildPii(o: PiiOptions) {
  const lowerFreq = new Map<string, number>();
  for (const t of o.texts) for (const m of t.matchAll(WORD)) if (/^\p{Ll}/u.test(m[0])) { const k = norm(m[0]); lowerFreq.set(k, (lowerFreq.get(k) ?? 0) + 1); }
  const prefixFreq = new Map<string, number>();
  for (const [w, n] of lowerFreq) if (w.length >= 6) prefixFreq.set(w.slice(0, 5), (prefixFreq.get(w.slice(0, 5)) ?? 0) + n);
  const protectStems = [...o.protect].filter((w) => w.length >= 4).map((w) => w.slice(0, Math.max(4, w.length - 1)));
  const startsWithAny = (w: string, stems: string[]) => stems.some((s) => w.startsWith(s));
  const own = o.ownHandles.map(norm);

  const given = o.givenNames.map(norm);
  const isGivenName = givenNameTest(given);
  const isSurnameLike = (n: string) => n.length >= 6 && /(ов|ова|ову|ев|ева|еву|ин|ина|ыну|ын|ына|ский|ская|ского|енко|енка|юк|чук|ых|ких|вич|ович|евич)$/.test(n);
  // "ordinary word": shares a stem with a lower-case word elsewhere in the corpus (relaxed test for sentence openers)
  const isOrdinaryOpener = (n: string) => (lowerFreq.get(n) ?? 0) >= 1 || (n.length >= 6 && (prefixFreq.get(n.slice(0, 5)) ?? 0) >= 1);
  const isSentenceStart = (t: string, idx: number) => idx <= 2 || /(^|[.!?…\n]\s*["«(]?)$/u.test(t.slice(Math.max(0, idx - 24), idx));
  const pubPairs = new Set((o.rules.publicPairs ?? []).map(norm));
  const pubInitials = new Set([...(o.rules.publicInitials ?? []), ...o.knownInitials].map(norm));
  const isPatronymic = (n: string) => /(?:ович|евич|ьевич|овна|евна|ьевна|ична)(?:а|у|ем|е|ы|и)?$/.test(n);
  const isSurname = (n: string) => n.length >= 4 && !isGivenName(n) && !isPatronymic(n);
  const publicTok = o.rules.publicTokens.map(norm);
  const isPublicToken = (n: string) => publicTok.some((p) => n === p || (n.startsWith(p) && n.length - p.length <= (p.length <= 4 ? 2 : 3)));
  const isCommonWord = (w: string) => {
    const n = norm(w);
    if ((lowerFreq.get(n) ?? 0) >= 2) return true;
    if (n.length >= 6 && (prefixFreq.get(n.slice(0, 5)) ?? 0) >= 3) return true;
    return protectStems.some((st) => n.startsWith(st));
  };
  const isKnownNonPrivate = (n: string) =>
    o.protect.has(n) || startsWithAny(n, o.placeStems) || startsWithAny(n, o.orgStems) || startsWithAny(n, o.notNameStems) || isPublicToken(n);
  // a capitalized given name stays a candidate even when its stem looks like an ordinary word ("Максим" ~ "максимально")
  const isCandidate = (w: string) => /^\p{Lu}\p{Ll}{2,}/u.test(w) && !isKnownNonPrivate(norm(w)) && (isGivenName(norm(w)) || !isCommonWord(w));
  const privatePairs = (o.rules.privatePairs ?? []).map(norm);
  const privateHit = (n: string, record: string) => o.rules.privateNames.find((p) =>
    n.startsWith(norm(p.stem)) && n.length - norm(p.stem).length <= 3 && !o.privateExempt?.get(record)?.has(norm(p.stem)));

  // address position (a vocative): followed by "!" / "," / ":", right after a greeting or title, or the last word of the
  // text after a comma or dash ("... спасибо, Иван."). NOT any capitalized word that merely opens a sentence.
  const isAddress = (t: string, idx: number, len: number) => {
    const before = t.slice(Math.max(0, idx - 24), idx);
    const after = t.slice(idx + len);
    return /^\s?[!,:]/u.test(after) ||
      /(здравствуй|добрый|доброго|привет|вітаю|коллега|колега|уважаем|шановн|господин|пане?|друг)\W*$/iu.test(before) ||
      (/^\s*[.!?…]*\s*$/u.test(after) && /[,—–-]\s*$/u.test(before));
  };

  /** What is still replaced of a name finding that touches a protected phrase: the finding itself, parts of it, or nothing. */
  function unshield(text: string, sp: Span, shielded: Range[]): Span[] {
    if (privatePairs.some((p) => norm(sp.token).includes(p))) return [sp];
    const hits = shielded.filter((r) => overlaps([r], sp.s, sp.e));
    const covered = (list: readonly Range[]) => list.some(([a, b]) => a <= sp.s && b >= sp.e);
    // initials and nicknames: only a longer phrase that holds all of it («С. А. <surname>», «смс-280»)
    if (sp.kind === 'initials' || sp.kind === 'nickname') return covered(phrases(shielded)) ? [] : [sp];
    const thing = ([a]: Range) => THING_CUE.test(text.slice(Math.max(0, a - 24), a));
    if (sp.kind === 'name_pair') {
      const unknown = outside(hits, text, sp.s, sp.e)
        .map(([s, e]) => ({ ...sp, s, e, token: text.slice(s, e) })).filter((part) => !isKnownNonPrivate(norm(part.token)));
      // fully covered, unless it reads as a person: single words only, one of them a given name, no cue
      if (!unknown.length) return !hits.some(thing) && personAmong(hits, text, isGivenName) ? [sp] : [];
      // a single protected word next to an unknown one is as likely a person: the pair goes as a whole
      if (!hits.every((h) => (h[2] ?? 1) >= 2 || thing(h))) return [sp];
      return unknown;
    }
    if (!covered(shielded)) return [sp];
    if (covered(phrases(shielded)) || thing(hits[0])) return [];
    // an item of a list of names of things: a neighbour across a comma or «и» is protected too (and is not a given name)
    const listed = shielded.some(([a, b]) => !isGivenName(norm(text.slice(a, b))) &&
      ((b <= sp.s && LIST_JOINT.test(text.slice(b, sp.s))) || (a >= sp.e && LIST_JOINT.test(text.slice(sp.e, a)))));
    if (sp.kind === 'name_single_start') return isGivenName(norm(sp.token)) && !listed ? [sp] : [];
    const before = text.slice(Math.max(0, sp.s - 24), sp.s);
    const after = text.slice(sp.e);
    if (GREETING.test(before)) return [sp];
    if (listed) return [];
    // a real form of address: «…, Name!», «Name, …» opening a sentence, «…, Name, …», «…, Name.» at the end. A word
    // that merely precedes a comma or colon in running text («фирмы Name, Spain») is not one.
    const vocative = /^\s?!/u.test(after) || (isSentenceStart(text, sp.s) && /^\s?[,:]/u.test(after)) ||
      (/[,—–]\s*$/u.test(before) && /^\s*([,:]|[.!?…]*\s*$)/u.test(after));
    return vocative || isGivenName(norm(sp.token)) ? [sp] : [];
  }

  function scrub(text: string, field: string, record: string, log: PiiLog, recToks?: Set<string>, keepNames = false): string {
    if (!text) return text;
    const spans: Span[] = [];
    const ctx = (idx: number, len: number) => text.slice(Math.max(0, idx - 45), idx + len + 45).replace(/\s+/g, ' ');
    const left = (kind: string, token: string, idx: number, reason: string) =>
      log.leftovers.push({ record, field, kind, token, context: ctx(idx, token.length), reason });

    // contacts
    for (const m of text.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) spans.push({ s: m.index!, e: m.index! + m[0].length, rep: o.contactPlaceholder, kind: 'email', token: m[0] });
    for (const m of text.matchAll(/(?:instagram|facebook|t\.me|vk\.com|ok\.ru|tiktok)\S*/gi)) spans.push({ s: m.index!, e: m.index! + m[0].length, rep: o.contactPlaceholder, kind: 'profile_link', token: m[0] });
    for (const m of text.matchAll(/(?<![\w])@[\p{L}\p{N}_.-]+/gu)) {
      if (!own.includes(norm(m[0]).replace(/[.\-]+$/, ''))) spans.push({ s: m.index!, e: m.index! + m[0].length, rep: o.namePlaceholder, kind: 'handle', token: m[0] });
    }
    // phones with separators (./phones.ts: dates, ranges, sizes and designations are not phones)
    for (const p of findPhones(text, (w) => o.protect.has(norm(w)))) spans.push({ ...p, rep: o.contactPlaceholder, kind: 'phone' });
    // private names from the local rules (anywhere, or only as a form of address)
    const words = [...text.matchAll(WORD)];
    for (const w of words) {
      const hit = privateHit(norm(w[0]), record);
      if (hit && (!hit.onlyAddress || isAddress(text, w.index!, w[0].length) || isSentenceStart(text, w.index!))) spans.push({ s: w.index!, e: w.index! + w[0].length, rep: o.namePlaceholder, kind: 'private_name', token: w[0] });
    }
    // name candidates: runs of consecutive candidate words separated by one space
    for (let i = 0; i < words.length; i++) {
      const isPubOrKnown = (k: number) => isKnownNonPrivate(norm(words[k][0]));
      const cand = (k: number) => isCandidate(words[k][0]);
      // a pair may mix an unknown word with a public/known one ("Александр Иванов"): extend over known capitalized words
      const capWord = (k: number) => /^\p{Lu}\p{Ll}{2,}/u.test(words[k][0]);
      if (!cand(i) && !(capWord(i) && isPublicToken(norm(words[i][0])) && i + 1 < words.length && cand(i + 1) && text.slice(words[i].index! + words[i][0].length, words[i + 1].index!) === ' ')) continue;
      let j = i;
      while (j + 1 < words.length && (cand(j + 1) || (capWord(j + 1) && isPublicToken(norm(words[j + 1][0])))) && text.slice(words[j].index! + words[j][0].length, words[j + 1].index!) === ' ') j++;
      const token = text.slice(words[i].index!, words[j].index! + words[j][0].length);
      const allPublic = Array.from({ length: j - i + 1 }, (_, k) => isPubOrKnown(i + k)).every(Boolean);
      if (j > i) {
        if (!allPublic && !pubPairs.has(norm(token))) spans.push({ s: words[i].index!, e: words[j].index! + words[j][0].length, rep: o.namePlaceholder, kind: 'name_pair', token });
      } else if (isAddress(text, words[i].index!, token.length) && !isKnownNonPrivate(norm(token))) {
        spans.push({ s: words[i].index!, e: words[i].index! + token.length, rep: o.namePlaceholder, kind: 'name_single_address', token });
      } else if (field !== 'terms' && isSentenceStart(text, words[i].index!) && !isKnownNonPrivate(norm(token))) {
        // a rare capitalized word that merely OPENS a sentence: Latin = variety / breeder (keep); a given name or a
        // surname-like word = a person (redact); an ordinary word (stem seen in lower case) = keep; otherwise ask the owner
        const n = norm(token);
        if (/^[A-Za-z-]+$/.test(token)) { /* keep */ }
        else if (isGivenName(n) || isSurnameLike(n)) spans.push({ s: words[i].index!, e: words[i].index! + token.length, rep: o.namePlaceholder, kind: 'name_single_start', token });
        else if (isOrdinaryOpener(n)) { /* keep */ }
        else log.keptOpeners.push({ record, field, kind: 'name_single_start', token, context: ctx(words[i].index!, token.length), reason: 'rare capitalized opener kept as an ordinary word' });
      }
      i = j;
    }
    // initials
    const nameSpans = spans.filter((x) => x.kind.startsWith('name') || x.kind === 'private_name');
    for (const m of text.matchAll(/(?<![\p{L}])\p{Lu}\.\s?\p{Lu}\.(?:\s?\p{Lu}\p{Ll}{2,})?|(?<![\p{L}])\p{Lu}\p{Ll}{2,}\s\p{Lu}\.(?:\s?\p{Lu}\.)?/gu)) {
      const surname = m[0].match(/\p{Lu}\p{Ll}{2,}/u)?.[0];
      const s = m.index!, e = s + m[0].length;
      if (surname && isKnownNonPrivate(norm(surname))) continue; // author / public expert / brand: keep
      if (!surname && pubInitials.has(norm(m[0]).replace(/[^\p{L}]/gu, ''))) continue; // the author's initials / an abbreviation: keep
      const adjacent = nameSpans.some((x) => x.s <= e + 3 && x.e >= s - 3);
      if (surname || adjacent) spans.push({ s, e, rep: o.namePlaceholder, kind: 'initials', token: m[0] });
      else left('initials', m[0], s, 'initials without a name next to them');
    }
    // nicknames with digits / underscores: product/variety codes unless address position or after "@"
    for (const m of text.matchAll(/(?<![\p{L}\d])\p{L}{3,}[_.-]?\d{2,}(?![\p{L}\d])|(?<![\p{L}\d])\p{L}{2,}_\p{L}{2,}(?![\p{L}\d])/gu)) {
      const n = norm(m[0]).replace(/[^\p{L}\p{N}]/gu, '');
      if (o.protect.has(norm(m[0])) || o.protect.has(n) || /^(sms|vsl|gisela|colt|early|gf|mm|kg|cm)/i.test(n)) continue;
      if (/^\s?%/u.test(text.slice(m.index! + m[0].length))) continue; // «<word>-28%» is a share, not a nickname
      if (text[m.index! - 1] === '@' || isAddress(text, m.index!, m[0].length)) spans.push({ s: m.index!, e: m.index! + m[0].length, rep: o.namePlaceholder, kind: 'nickname', token: m[0] });
    }
    if (keepNames) { // explicit config rule (author-recommended sellers): names stay, contacts/phones/handles are still removed
      const NAME_KINDS = ['name_pair', 'name_single_address', 'name_single_start', 'private_name', 'nickname', 'initials'];
      const before = spans.length;
      for (let k = spans.length - 1; k >= 0; k--) if (NAME_KINDS.includes(spans[k].kind)) spans.splice(k, 1);
      if (before !== spans.length) log.redacted['kept_by_recommended_seller_rule'] = (log.redacted['kept_by_recommended_seller_rule'] ?? 0) + (before - spans.length);
    }
    // words audited as non-names in this record: a name finding made of them alone is dropped. A finding that also holds
    // any other word stays whole, and contacts, handles and the owner's private names and pairs are never dropped.
    const audited = o.notNames?.get(record);
    if (audited) {
      for (let k = spans.length - 1; k >= 0; k--) {
        const sp = spans[k];
        // nicknames (digits, underscores) are never audited away; initials only when they are the public ones
        if (!SHIELDABLE.includes(sp.kind) || sp.kind === 'nickname' || privatePairs.some((p) => norm(sp.token).includes(p))) continue;
        const runs = [...sp.token.matchAll(/\p{L}+/gu)].map((m) => norm(m[0]));
        const long = runs.filter((w) => w.length >= 2);
        const letters = runs.filter((w) => w.length === 1).join('');
        if (long.length && long.every((w) => audited.has(w)) && (!letters || pubInitials.has(letters))) spans.splice(k, 1);
      }
    }
    // protected phrases are not names. A person may be called like a variety, so see `unshield` for how much a hit
    // is allowed to suppress. Never for contacts, handles or the owner's private names.
    const shielded = o.protectedRanges?.(text) ?? [];
    if (shielded.length) {
      const next = spans.flatMap((sp): Span[] => {
        if (!SHIELDABLE.includes(sp.kind) || !overlaps(shielded, sp.s, sp.e)) return [sp];
        const parts = unshield(text, sp, shielded);
        if (parts.length !== 1 || parts[0] !== sp) log.shielded.push({ record, field, kind: sp.kind, token: sp.token, context: ctx(sp.s, sp.e - sp.s), reason: parts.length ? 'trimmed by a protected phrase' : 'kept: protected phrase' });
        return parts;
      });
      spans.length = 0;
      spans.push(...next);
    }
    if (!spans.length) return text;

    // resolve overlaps (longer first), then apply from the end
    spans.sort((a, b) => a.s - b.s || (b.e - b.s) - (a.e - a.s));
    const keep: Span[] = [];
    for (const sp of spans) if (!keep.length || sp.s >= keep[keep.length - 1].e) keep.push(sp);
    let out = text;
    for (const sp of [...keep].reverse()) {
      out = out.slice(0, sp.s) + sp.rep + out.slice(sp.e);
      log.redacted[sp.kind] = (log.redacted[sp.kind] ?? 0) + 1;
      for (const w of sp.token.matchAll(WORD)) {
        const n = norm(w[0]);
        if (isKnownNonPrivate(n) && sp.kind !== 'private_name') continue; // public / vocabulary words are never "the name"
        if (sp.kind === 'private_name' || (sp.kind === 'name_pair' && isSurname(n))) log.redactedTokens.add(n); // corpus-wide + oracle: SURNAMES / private names only
        if (n.length >= 4 && ['name_pair', 'name_single_address', 'name_single_start', 'private_name', 'nickname'].includes(sp.kind)) recToks?.add(n);
      }
      if (sp.kind === 'name_pair') {
        const k = norm(sp.token);
        const e = log.pairRecords.get(k) ?? { records: new Set<string>(), first: { record, field, kind: 'name_pair', token: sp.token, context: ctx(sp.s, sp.e - sp.s), reason: 'redacted pair that recurs: public expert?' } };
        e.records.add(record); log.pairRecords.set(k, e);
      }
    }
    return out;
  }
  // Once a name is identified in a record, its other occurrences in the SAME record (any field, any case, with an
  // inflection of up to 3 letters) are redacted too.
  function propagate(text: string, toks: ReadonlySet<string>, log: PiiLog, record: string, field: string, kind = 'propagated'): string {
    if (!text || !toks.size) return text;
    const list = [...toks];
    // within the record that identified the name only a longer phrase shelters it; elsewhere any protected word does
    const all = o.protectedRanges?.(text) ?? [];
    const shielded = kind === 'propagated' ? phrases(all) : all;
    // test every hyphen-separated part of a word on its own ("<имя>-слово" must not hide the name)
    // an audit spares a word from other records' names only: within the record, a word that is also part of a removed
    // finding there contradicts its entry and goes
    const audited = kind === 'propagated' ? undefined : o.notNames?.get(record);
    return text.replace(WORD, (w: string, at: number) => {
      let offset = at;
      return w.split('-').map((part) => {
        const start = offset;
        offset += part.length + 1;
        const n = norm(part);
        if (n.length < 4 || (audited?.has(n) && !privateHit(n, record))) return part;
        const exempt = o.privateExempt?.get(record);
        const hit = list.some((t) => !exempt?.has(t) && (n === t || (n.startsWith(t) && n.length - t.length <= 3)));
        if (!hit) return part;
        if (!privateHit(n, record) && overlaps(shielded, start, start + part.length)) {
          log.shielded.push({ record, field, kind, token: part, context: text.slice(Math.max(0, start - 45), start + part.length + 45).replace(/\s+/g, ' '), reason: 'kept: protected phrase' });
          return part;
        }
        log.redacted[kind] = (log.redacted[kind] ?? 0) + 1;
        return o.namePlaceholder;
      }).join('-');
    });
  }
  return { scrub, propagate, isKnownNonPrivate, isPublicToken };
}
