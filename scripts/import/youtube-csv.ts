// Adapter: YouTube spreadsheet exports (answers / transcripts / videos CSV + handbook.md)
// -> common document schema. All source-specific knowledge lives in sources/<id>.config.ts.
import { loadReview, reviewDisputes, type FoundDispute } from '../lib/disputes.ts';
import { applyCorrections, loadCorrections, type Applied } from '../lib/corrections.ts';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  anonymize, cleanText, handleNameTokens, parseClock, parseMdLink, readCsv, scrubAskerName, sha256, splitList, uniq, youtubeId,
  type ColumnCheck, type Row,
} from '../lib/common.ts';
import { synonymsSeed, type SynonymSeed } from '../../sources/vocab/synonyms.seed.ts';
import { givenNames, knownInitials, notNameStems, orgAndBrandStems, placeStems } from '../../sources/vocab/pii-allow.ts';
import { buildPii, newPiiLog, type PiiRules } from '../lib/pii.ts';
import { buildProtector, givenNameTest, isShielded, overlaps, personAmong } from '../lib/protect.ts';

type Config = typeof import('../../sources/matsenko-youtube.config.ts').default;

export interface PreparedDoc {
  source_id: string; source_doc_id: string; legacy_no: string | null; doc_type: string;
  question: string | null; text_original: string; text_clean: string;
  key_facts: string | null; context: string | null; low_info: boolean;
  crops: string[]; categories: string[]; varieties: string[]; rootstocks: string[]; terms: string[];
  language: string; fts_config: string;
  media_ref: string | null; // YouTube video id (media items are identified by it, never by row number)
  url: string | null;
  timestamp_start: number | null; timestamp_end: number | null;
  date: string | null; date_approx: boolean; speaker: string | null; content_hash: string;
  is_hidden: boolean; duplicate_of: string | null; // duplicate_of = source_doc_id of the kept version
  // tags derived from the text through confirmed synonym groups (kept apart from the sheet's own tags)
  varieties_derived: string[]; rootstocks_derived: string[];
  speaker_roles: string[]; // roles, never a name (the `speaker` text is dropped)
}
export interface PreparedVideo {
  source_id: string; source_media_id: string; title: string; url: string; kind: string;
  published_at: string | null; meta: Record<string, unknown>;
}

const nz = (s: string | undefined | null): string | null => (s && s.trim() ? s.trim() : null);

export function prepare(config: Config, dataDir: string, otherSourceHashes: Set<string>, extraSynonyms: SynonymSeed[] = []) {
  const id = config.id;
  const report: Record<string, unknown> = {};
  const checks: ColumnCheck[] = [];
  const anon = (s: string) => anonymize(s, config.anonymize.ownHandles, config.anonymize.mentionReplacement);
  const clean = (s: string) => cleanText(s, config.cleaning.removePatterns);
  const topEntries = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);

  // ---- vocab lookups -------------------------------------------------------
  const lookup = new Map<string, SynonymSeed>();
  for (const s of [...synonymsSeed, ...extraSynonyms]) for (const v of [s.canonical.toLowerCase(), ...s.variants]) lookup.set(v.toLowerCase(), s);
  const unmappedEntities = new Map<string, number>();
  const classify = (cell: string) => {
    const out = { varieties: [] as string[], rootstocks: [] as string[], terms: [] as string[] };
    for (const raw of splitList(cell)) {
      const t = raw.replace(/\s+/g, ' ');
      if (/^[\s—–-]*$/.test(t) || /^[\d\s.,×x]+$/.test(t)) continue; // dashes / bare numbers are noise
      const parts = [t, ...(t.match(/^(.*?)\s*\((.*)\)$/)?.slice(1, 3) ?? [])].map((x) => x.trim().toLowerCase());
      const hit = parts.map((p) => lookup.get(p)).find(Boolean);
      if (hit) {
        const bucket = hit.entity_type === 'variety' ? 'varieties' : hit.entity_type === 'rootstock' ? 'rootstocks' : 'terms';
        out[bucket].push(hit.canonical);
      } else {
        out.terms.push(t);
        const k = t.toLowerCase();
        unmappedEntities.set(k, (unmappedEntities.get(k) ?? 0) + 1);
      }
    }
    return { varieties: uniq(out.varieties), rootstocks: uniq(out.rootstocks), terms: uniq(out.terms) };
  };

  // categories: primary first; extras never add 'other'; informationless values are ignored
  const ignoreCat = new Set<string>(config.ignoreCategoryValues);
  const catMap = config.categoryMap as Record<string, string>;
  const unmappedCategories = new Map<string, number>();
  const lookupCat = (name: string) => catMap[name] ?? catMap[name.replace(/\s*\(.*\)\s*$/, '').trim()];
  const mapCategories = (primary: string, extra: string) => {
    const out: string[] = [];
    const p = primary.trim();
    if (p && !ignoreCat.has(p)) {
      const s = lookupCat(p);
      if (s) out.push(s); else unmappedCategories.set(p, (unmappedCategories.get(p) ?? 0) + 1);
    }
    for (const n of extra.split(';').map((x) => x.trim()).filter(Boolean)) {
      if (ignoreCat.has(n)) continue;
      const s = lookupCat(n);
      if (!s) unmappedCategories.set(n, (unmappedCategories.get(n) ?? 0) + 1);
      else if (s !== 'other') out.push(s);
    }
    return uniq(out.length ? out : ['other']);
  };

  // crops: keyword detection; default only when nothing is found
  const cropRes = Object.entries(config.cropPatterns).map(([slug, p]) => [slug, new RegExp(p, 'iu')] as const);
  const exclRes = config.cropTextExclusions.map((p) => new RegExp(p, 'giu'));
  const stripExcluded = (text: string) => exclRes.reduce((t, re) => t.replace(re, ' '), text);
  const detectCrops = (text: string) => {
    const t = stripExcluded(text);
    return cropRes.filter(([, re]) => re.test(t)).map(([s]) => s);
  };
  const generalCulture: string[] = [];
  const unmappedCultures = new Map<string, number>();
  const cropsFromCulture = (culture: string | undefined, no: string) => {
    if (!culture) return [config.defaults.crop];
    const found = detectCrops(culture);
    if (found.length) return found;
    if (config.generalCropWords.some((w) => culture.toLowerCase().includes(w))) {
      generalCulture.push(no);
      return [config.generalCropSlug];
    }
    unmappedCultures.set(culture, (unmappedCultures.get(culture) ?? 0) + 1);
    return [config.defaults.crop];
  };

  // ---- videos: merge duplicate rows by YouTube id ----------------------------
  const vRead = readCsv(join(dataDir, config.files.videos), config.columns.videos);
  checks.push({ ...vRead.check, file: config.files.videos });
  const rowsById = new Map<string, Row[]>();
  const brokenLinks: string[] = [];
  for (const r of vRead.rows) {
    const vid = youtubeId(r.url);
    if (!vid) { brokenLinks.push(`videos №${r.no}`); continue; }
    rowsById.set(vid, [...(rowsById.get(vid) ?? []), r]);
  }
  const videos: PreparedVideo[] = [];
  const idByNo = new Map<string, string>(); // any legacy row number -> YouTube id
  const mergeLog: { youtube_id: string; kept_no: string; merged_nos: string[] }[] = [];
  const isShortRow = (r: Row) => /shorts/i.test(r.origin) || Number(r.no) >= config.shortsFromNo;
  for (const [vid, rs] of rowsById) {
    const primary = rs.find((x) => !/shorts/i.test(x.origin)) ?? rs[0]; // playlist row wins
    rs.forEach((x) => idByNo.set(x.no, vid));
    if (rs.length > 1) mergeLog.push({ youtube_id: vid, kept_no: primary.no, merged_nos: rs.filter((x) => x !== primary).map((x) => x.no) });
    const approxYear = primary.published_at.match(/≈\s*(\d{4})/)?.[1];
    videos.push({
      source_id: id, source_media_id: vid, title: clean(primary.title), url: primary.url,
      kind: rs.length === 1 && isShortRow(primary) ? 'short' : /shorts/i.test(primary.origin) ? 'short' : 'video',
      published_at: /^\d{4}-\d{2}-\d{2}$/.test(primary.published_at) ? primary.published_at : null,
      meta: {
        legacy_nos: rs.map((x) => x.no), origin: primary.origin,
        comments_total: Number(primary.comments_total) || null, author_replies: Number(primary.author_replies) || null,
        status: primary.status, transcript_status: primary.transcript_status, processed_at: primary.processed_at,
        transcript_summary: primary.transcript_summary || null,
        published_year_approx: approxYear ? Number(approxYear) : null,
      },
    });
  }
  const videoIds = new Set(videos.map((v) => v.source_media_id));
  const mergedIds = new Set(mergeLog.map((m) => m.youtube_id));
  const nonPrimaryNos = new Set(mergeLog.flatMap((m) => m.merged_nos));

  // ---- documents ---------------------------------------------------------------
  const docs: PreparedDoc[] = [];
  const seen = new Map<string, { no: string; url: string | null }>();
    const dupCross: string[] = [];
  const emptyRecords: string[] = [];
  const noContext: string[] = [];
  const unknownVideo: string[] = [];
  const videoConflicts: string[] = [];
  const badDates: string[] = [];
  const timeMismatch: string[] = [];
  const timeBad: string[] = [];
  const phoneFlagged: string[] = [];
  const serviceNotes: string[] = [];
  const lowInfoList: string[] = [];
  const shortKept: string[] = [];
  const timestampOnly: string[] = [];
  const authorComments: string[] = [];
  const phoneRedacted: Record<string, number> = {};
  const fragVideoNo = new Map<string, string>(); // fragment row no -> the video row no written in the sheet
  let relinkedReplies = 0;
  let relinkedFragments = 0;

  const idCollisions: string[] = [];
  const usedIds = new Set<string>();
  // On a collision the id gets a stable suffix from the source row number (not from processing order).
  const uniqueId = (base: string, legacyNo: string) => {
    let idv = base;
    if (usedIds.has(idv)) { idCollisions.push(`${base} (row ${legacyNo})`); idv = `${base}~${legacyNo}`; }
    usedIds.add(idv);
    return idv;
  };
  const sameText: { a: string; b: string }[] = [];
  const push = (d: Omit<PreparedDoc, 'content_hash' | 'is_hidden' | 'duplicate_of' | 'varieties_derived' | 'rootstocks_derived' | 'speaker_roles'>, url: string | null) => {
    const content_hash = sha256([d.doc_type, d.question ?? '', d.text_original].join('\u0001'));
    const label = `${d.doc_type} №${d.legacy_no}`;
    const prev = seen.get(content_hash);
    if (prev) sameText.push({ a: prev.no, b: label }); // identical text, different record: BOTH are kept
    else seen.set(content_hash, { no: label, url });
    if (otherSourceHashes.has(content_hash)) dupCross.push(label);
    docs.push({ ...d, content_hash, is_hidden: false, duplicate_of: null, varieties_derived: [], rootstocks_derived: [], speaker_roles: [] });
  };
  const phoneRe = /(\+?\d[\d\s\-()]{8,}\d)/;
  const SERVICE = new RegExp(config.cleaning.removePatterns.join('|'), 'iu');
  const redactRe = new RegExp(config.phoneRedaction.pattern, 'gu');
  const authorCommentRe = new RegExp(config.authorCommentQuestionPattern, 'u');

  // owner-approved corrections of single cells, applied to the raw rows BEFORE any processing (incl. the name rules)
  const corrections = config.files.corrections ? loadCorrections(join(dataDir, config.files.corrections), {
    answer: ['question', 'answer', 'key_facts', 'entities', 'thread_context', 'clarifications'],
    transcript: ['fragment_text', 'key_facts', 'entities', 'notes'],
  }) : [];
  const corrected: Applied[] = [];

  // ---- answers -------------------------------------------------------------
  const aRead = readCsv(join(dataDir, config.files.answers), config.columns.answers);
  corrected.push(...applyCorrections(corrections, 'answer', aRead.rows));
  checks.push({ ...aRead.check, file: config.files.answers });
  const cropSamples: { no: string; crops: string[]; hit: string }[] = [];
  const cropCounts = new Map<string, number>();
  // words that are variety/rootstock/term names must never be scrubbed as "names"
  const protectWords = new Set<string>();
  for (const s of [...synonymsSeed, ...extraSynonyms]) {
    for (const v of [s.canonical, ...s.variants]) for (const w of v.toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= 3) protectWords.add(w.replace(/ё/g, 'е'));
  }
  // personal-data rules of the owner (LOCAL file: lists of public and private names)
  const rulesPath = join(dataDir, 'pii-rules.json');
  const piiRules: PiiRules = existsSync(rulesPath) ? JSON.parse(readFileSync(rulesPath, 'utf8')) : { publicTokens: [], privateNames: [] };
  // never names: every vocabulary spelling, the source's list of variety / product names, public persons by FULL name,
  // surnames listed as public on their own (single publicTokens are not protected here: they may be given names)
  for (const p of piiRules.publicPersons ?? []) {
    if ((p.match(/\p{L}+/gu)?.length ?? 0) < 2) throw new Error(`pii-rules.json: publicPersons needs full names; a single word belongs to publicSurnames (entry ${(piiRules.publicPersons ?? []).indexOf(p) + 1})`);
  }
  const protectedRanges = buildProtector([
    ...[...synonymsSeed, ...extraSynonyms].flatMap((s) => [s.canonical, ...s.variants]),
    ...config.pii.protectedNames,
    ...(piiRules.publicPersons ?? []),
    ...(piiRules.publicSurnames ?? []),
  ]);
  const isGivenName = givenNameTest(givenNames);
  const nameScrub = { openings: 0, midReplacements: 0, repliesTouched: 0, nameLikeOpenings: 0 };
  const namesReview: { no: string; phrase: string }[] = []; // LOCAL file only (contains real text)
  const GREETINGS = /^(коллега|здравствуйте|добрый|доброго|уважаемый|уважаемая|дякую|спасибо|привет|вітаю|добрий|приветствую|да|нет)/i;
  for (const [ri, r] of aRead.rows.entries()) {
    if (!r.answer) { emptyRecords.push(`answer №${r.no} (no answer text)`); continue; }
    // the asker's name parts come from the dropped question_author handle, in memory only
    const askerTokens = handleNameTokens(aRead.dropped[ri]['Автор вопроса'] ?? '');
    let touched = false;
    const anonR = (s: string, countOpening = false) => {
      const res = scrubAskerName(anon(s), askerTokens, protectWords, config.anonymize.mentionReplacement, protectedRanges);
      if (countOpening && res.opening) nameScrub.openings++;
      nameScrub.midReplacements += res.mid;
      if (res.opening || res.mid) touched = true;
      return res.text;
    };
    if (SERVICE.test([r.question, r.answer, r.key_facts, r.thread_context].join(' '))) serviceNotes.push(`answer №${r.no}`);
    const m = r.date.match(/^≈(\d{2})\.(\d{4})$/);
    if (!m) badDates.push(`answer №${r.no}: "${r.date}"`);

    const vid = youtubeId(parseMdLink(r.video)?.url);
    if (!vid || !videoIds.has(vid)) unknownVideo.push(`answer №${r.no}`);
    else if (mergedIds.has(vid)) relinkedReplies++;
    const answerUrl = parseMdLink(r.answer_url)?.url ?? null;
    if (!answerUrl) brokenLinks.push(`answer №${r.no} (answer_url)`);

    // question: empty -> null; "— (own comment ...)" -> author_comment
    const isAuthorComment = authorCommentRe.test(r.question);
    if (isAuthorComment) authorComments.push(r.no);
    const question = isAuthorComment ? null : nz(clean(anonR(r.question)));
    if (!r.thread_context && !isAuthorComment && question) noContext.push(r.no);

    let textOriginal = anonR(r.answer, true);
    let textClean = clean(textOriginal);
    let keyFacts = nz(clean(anonR(r.key_facts)));
    let context = nz([r.thread_context, r.clarifications].filter(Boolean).map((x) => clean(anonR(x))).join('\n\n'));
    if (touched) nameScrub.repliesTouched++;
    // General rule for names the handle does not reveal (Latin display names, nicknames): a 2-3 word opening
    // where every word is Capitalized or lower-case Latin, none is a greeting or a protected variety/term name,
    // followed by ! . , : ; is treated as "Name Surname" and removed. Every removal is listed in names-review.csv
    // (LOCAL) so false positives can be restored through config.anonymize.keepOpenings.
    const nl = textOriginal.match(/^\s*(\p{L}[\p{L}'’-]{2,}(?:\s+\p{L}[\p{L}'’-]{2,}){1,2})\s*[!?.,:;]+\s*/u);
    if (nl) {
      const words = nl[1].split(/\s+/);
      // only an opening made of protected phrases and nothing else is kept for them, unless it reads as a person
      const at = nl[0].indexOf(nl[1]);
      const ranges = protectedRanges(textOriginal);
      const kept = isShielded(ranges, textOriginal, at, nl[1].length) &&
        !personAmong(ranges.filter(([a, b]) => a >= at && b <= at + nl[1].length), textOriginal, isGivenName);
      const nameLike = !kept &&
        words.every((w) => /^\p{Lu}/u.test(w) || /^[a-z'’-]+$/.test(w)) &&
        !words.some((w) => GREETINGS.test(w) || protectWords.has(w.toLowerCase().replace(/ё/g, 'е'))) &&
        !(config.anonymize.keepOpenings as readonly string[]).includes(nl[1]);
      if (nameLike) {
        namesReview.push({ no: r.no, phrase: nl[1] });
        textOriginal = textOriginal.slice(nl[0].length);
        textClean = clean(textOriginal);
        nameScrub.nameLikeOpenings++;
      }
    }
    let questionOut = question;

    // the author's own business phone: redacted everywhere except text_original
    if (config.phoneRedaction.answerNos.includes(r.no)) {
      const ph = config.phoneRedaction.placeholder;
      let n = 0;
      const red = (s: string | null) => (s == null ? s : s.replace(redactRe, () => { n++; return ph; }));
      textClean = red(textClean) as string; keyFacts = red(keyFacts); context = red(context); questionOut = red(questionOut);
      phoneRedacted[`answer №${r.no}`] = n;
    } else if ([textOriginal, r.question, context ?? ''].some((x) => phoneRe.test(x))) {
      phoneFlagged.push(`answer №${r.no}`);
    }

    // reply that is only a clock value -> link to that video moment
    let url = answerUrl;
    let tsStart: number | null = null;
    let isTimestampOnly = false;
    if (/^\s*\d{1,2}:\d{2}(:\d{2})?\s*$/.test(r.answer) && vid) {
      const sec = parseClock(r.answer.trim());
      if (sec != null) {
        isTimestampOnly = true; tsStart = sec; url = `https://www.youtube.com/watch?v=${vid}&t=${sec}s`;
        timestampOnly.push(`answer №${r.no} -> ${sec}s`);
      }
    }

    // short replies: keep; low_info only when the question gives no context
    const short = textClean.length < config.lowInfo.maxAnswerChars;
    const vague = !questionOut || questionOut.length < config.lowInfo.minQuestionChars;
    const lowInfo = short && !isTimestampOnly && vague;
    if (short) (lowInfo ? lowInfoList : shortKept).push(r.no);

    // crops by keywords in question + answer + entities
    const detected = detectCrops([questionOut ?? '', textClean, r.entities].join('\n'));
    const crops = detected.length ? detected : [config.defaults.crop];
    crops.forEach((c) => cropCounts.set(c, (cropCounts.get(c) ?? 0) + 1));
    if (detected.length && !(detected.length === 1 && detected[0] === config.defaults.crop) && cropSamples.length < 20) {
      const hay = [questionOut ?? '', textClean].join(' ');
      const re = cropRes.find(([s]) => s === detected.find((d) => d !== config.defaults.crop) ?? detected[0])![1];
      const at = hay.search(re);
      cropSamples.push({ no: r.no, crops: detected, hit: hay.slice(Math.max(0, at - 25), at + 35).replace(/\s+/g, ' ') });
    }

    push({
      source_id: id,
      source_doc_id: uniqueId(answerUrl?.match(/[?&]lc=([\w.-]+)/)?.[1] ?? `row-${r.no}`, r.no),
      legacy_no: r.no, doc_type: isAuthorComment ? 'author_comment' : 'answer',
      question: questionOut, text_original: textOriginal, text_clean: textClean,
      key_facts: keyFacts, context, low_info: lowInfo,
      crops, categories: mapCategories(r.category, r.extra_categories), ...classify(r.entities),
      language: config.defaults.language, fts_config: config.defaults.fts_config,
      media_ref: vid, url, timestamp_start: tsStart, timestamp_end: null,
      date: m ? `${m[2]}-${m[1]}-01` : null, date_approx: true, speaker: nz(r.answer_author),
    }, answerUrl);
  }

  // ---- transcripts ---------------------------------------------------------
  const tRead = readCsv(join(dataDir, config.files.transcripts), config.columns.transcripts);
  corrected.push(...applyCorrections(corrections, 'transcript', tRead.rows));
  // a corrected fragment is ranked among its near-duplicates by its ORIGINAL length: a correction never switches versions
  const shortened = new Map(corrected.filter((c) => c.field === 'fragment_text').map((c) => [c.no, c.old.length - c.new.length]));
  const rankLength = (d: PreparedDoc) => d.text_clean.length + (shortened.get(d.legacy_no ?? '') ?? 0);
  checks.push({ ...tRead.check, file: config.files.transcripts });
  for (const r of tRead.rows) {
    if (!r.fragment_text) { emptyRecords.push(`transcript №${r.no} (no text)`); continue; }
    if (SERVICE.test([r.fragment_text, r.key_facts, r.notes, r.video].join(' '))) serviceNotes.push(`transcript №${r.no}`);
    const linkVid = youtubeId(parseMdLink(r.video)?.url);
    const noVid = r.video_no ? idByNo.get(r.video_no) ?? null : null;
    const vid = linkVid ?? noVid;
    if (!vid || !videoIds.has(vid)) unknownVideo.push(`transcript №${r.no}`);
    else if (linkVid && noVid && linkVid !== noVid) videoConflicts.push(`transcript №${r.no}: video_no ${r.video_no} vs link`);
    if (r.video_no && nonPrimaryNos.has(r.video_no)) relinkedFragments++;
    fragVideoNo.set(r.no, r.video_no);
    const moment = parseMdLink(r.moment_url);
    if (!moment) brokenLinks.push(`transcript №${r.no} (moment_url)`);
    // The moment link is the ground truth; the sheet's clock cells are mm:ss shown as hh:mm:ss.
    const urlT = moment?.url.match(/[?&]t=(\d+)s?/)?.[1];
    const parsedStart = parseClock(r.start);
    const parsedEnd = parseClock(r.end);
    const start = urlT != null ? Number(urlT) : parsedStart;
    if (start == null) timeBad.push(`transcript №${r.no}: no usable start`);
    else if (parsedStart != null && urlT != null && parsedStart !== start) timeMismatch.push(`transcript №${r.no}`);
    if (parsedEnd == null || (start != null && parsedEnd < start)) timeBad.push(`transcript №${r.no}: end "${r.end}"`);
    const text = anon(r.fragment_text);
    if (phoneRe.test(text)) phoneFlagged.push(`transcript №${r.no}`);
    push({
      source_id: id,
      source_doc_id: uniqueId(`${vid ?? 'unknown'}@${start ?? 'na'}`, r.no),
      legacy_no: r.no, doc_type: 'transcript',
      question: null, text_original: text, text_clean: clean(text),
      key_facts: nz(clean(anon(r.key_facts))), context: nz(clean(anon(r.notes))), low_info: false,
      crops: cropsFromCulture(r.culture, r.no), categories: mapCategories(r.category, r.extra_categories), ...classify(r.entities),
      language: config.defaults.language, fts_config: config.defaults.fts_config,
      media_ref: vid, url: moment?.url ?? null,
      timestamp_start: start, timestamp_end: parsedEnd != null && start != null && parsedEnd >= start ? parsedEnd : null,
      date: null, date_approx: false, speaker: nz(r.speaker),
    }, moment?.url ?? null);
  }

  // ---- near-duplicate fragments of merged videos --------------------------------
  // A merged video may have been transcribed once per old row number. Per (media, start second) keep ONE
  // version active: the longer text (tie: the playlist row). The rest are hidden with duplicate_of, so
  // legacy references (handbook "вN", legacy_no) still resolve and nothing is deleted.
  const nearDuplicates: Record<string, unknown>[] = [];
  const groupsByStart = new Map<string, PreparedDoc[]>();
  for (const d of docs) {
    if (d.doc_type !== 'transcript' || !d.media_ref || !mergedIds.has(d.media_ref) || d.timestamp_start == null) continue;
    const k = `${d.media_ref}@${d.timestamp_start}`;
    groupsByStart.set(k, [...(groupsByStart.get(k) ?? []), d]);
  }
  for (const [k, g] of groupsByStart) {
    if (g.length < 2 || new Set(g.map((d) => fragVideoNo.get(d.legacy_no ?? ''))).size < 2) continue;
    const primaryNo = mergeLog.find((m) => m.youtube_id === g[0].media_ref)?.kept_no;
    const ranked = [...g].sort((x, y) =>
      rankLength(y) - rankLength(x) ||
      Number(fragVideoNo.get(y.legacy_no ?? '') === primaryNo) - Number(fragVideoNo.get(x.legacy_no ?? '') === primaryNo));
    const keep = ranked[0];
    for (const d of ranked.slice(1)) {
      d.is_hidden = true; d.duplicate_of = keep.source_doc_id;
      nearDuplicates.push({
        media: k, kept_fragment: keep.legacy_no, kept_chars: keep.text_clean.length,
        hidden_fragment: d.legacy_no, hidden_chars: d.text_clean.length,
        kept_from_video_row: fragVideoNo.get(keep.legacy_no ?? ''), hidden_from_video_row: fragVideoNo.get(d.legacy_no ?? ''),
      });
    }
  }

  // ---- record-specific redactions (patterns from the config; applied to every text field of that record) ------
  const redactionLog: { no: string; why: string; hits: number }[] = [];
  for (const rule of config.anonymize.redactions) {
    const re = new RegExp(rule.pattern, 'giu');
    let hits = 0;
    for (const d of docs) {
      if (d.legacy_no !== rule.no || (rule.type === 'transcript') !== (d.doc_type === 'transcript')) continue;
      for (const f of ['question', 'text_original', 'text_clean', 'key_facts', 'context'] as const) {
        const v = d[f];
        if (!v) continue;
        const next = v.replace(re, () => { hits++; return ''; }); // count first, then substitute below
        if (next !== v) d[f] = v.replace(new RegExp(rule.pattern, 'giu'), rule.replacement);
      }
      d.content_hash = sha256([d.doc_type, d.question ?? '', d.text_original].join('\u0001'));
    }
    redactionLog.push({ no: `${rule.type} #${rule.no}`, why: rule.why, hits });
  }

  // ---- speakers -> roles (never a name or a region) ---------------------------------------------------------------
  const unknownSpeakers = new Map<string, number>();
  for (const d of docs) {
    const key = (d.speaker ?? '').trim();
    const known = config.speakerRoles.find((r) => new RegExp(r.pattern, 'iu').test(key))?.roles;
    d.speaker_roles = known ? [...known] : key ? ['unknown'] : [];
    if (key && !known) unknownSpeakers.set(key, (unknownSpeakers.get(key) ?? 0) + 1);
    d.speaker = null;
  }

  // ---- personal-data rules (Phase A2) ------------------------------------------------------------------------
  const protectForPii = new Set<string>(protectWords);
  for (const h of config.anonymize.ownHandles) for (const w of h.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 3) protectForPii.add(w);
  // audited non-names, found by the record's stable id (row numbers can move between exports). A word of one of the
  // owner's private names or pairs can never be audited away.
  const lowerE = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
  const pairWords = new Set((piiRules.privatePairs ?? []).flatMap((p) => lowerE(p).split(/[^\p{L}]+/u)).filter((w) => w.length >= 2));
  const isPrivateWord = (w: string) => pairWords.has(w) || piiRules.privateNames.some((p) => w.startsWith(lowerE(p.stem)));
  const notNames = new Map<string, Set<string>>(); // record key as the name rules use it
  const auditStale: string[] = []; // entries whose record or word is gone: review them
  const auditConflicts: string[] = []; // words that are (part of) a name here: removed all the same
  for (const e of config.pii.notNames) {
    const d = docs.find((x) => x.source_doc_id === e.id);
    if (!d) { auditStale.push(`${e.id}: record not found`); continue; }
    const key = d.doc_type[0] + d.legacy_no;
    const set = notNames.get(key) ?? new Set<string>();
    for (const w of e.words.map(lowerE)) {
      if (isPrivateWord(w)) auditConflicts.push(`${key}: ${w} (private name)`);
      else set.add(w);
    }
    notNames.set(key, set);
  }
  // the owner's private names do not apply in the records listed in their `notIn` (LOCAL rules file). Every entry must
  // still point at a record that holds the word: a stale one stops the run instead of silently changing what is removed.
  const privateExempt = new Map<string, Set<string>>();
  const exemptWords = new Map<string, number>(); // `record|stem` -> occurrences before the rules ran
  const stemWords = (d: (typeof docs)[number], stem: string) =>
    ([d.question, d.text_original, d.text_clean, d.key_facts, d.context, ...d.terms].filter(Boolean).join('\n').match(/\p{L}+/gu) ?? [])
      .map(lowerE).filter((w) => w.startsWith(stem) && w.length - stem.length <= 3);
  for (const [i, p] of piiRules.privateNames.entries()) {
    const stem = lowerE(p.stem);
    for (const id of p.notIn ?? []) {
      const d = docs.find((x) => x.source_doc_id === id);
      const words = d ? stemWords(d, stem) : [];
      if (!d || !words.length) throw new Error(`pii-rules.json: privateNames entry ${i + 1}: notIn ${id}: ${d ? 'the word is not in this record' : 'record not found'}`);
      const key = d.doc_type[0] + d.legacy_no;
      privateExempt.set(key, (privateExempt.get(key) ?? new Set()).add(stem));
      exemptWords.set(`${key}|${stem}`, words.length);
      const kept = notNames.get(key) ?? new Set<string>();
      words.forEach((w) => kept.add(w));
      notNames.set(key, kept);
    }
  }
  const pii = buildPii({
    notNames,
    privateExempt,
    texts: docs.flatMap((d) => [d.question, d.text_original, d.text_clean, d.key_facts, d.context, ...d.terms].filter(Boolean) as string[]),
    protect: protectForPii, placeStems, orgStems: orgAndBrandStems, notNameStems, givenNames, knownInitials, ownHandles: [...config.anonymize.ownHandles],
    rules: piiRules, protectedRanges, namePlaceholder: config.anonymize.mentionReplacement, contactPlaceholder: config.pii.contactPlaceholder,
  });
  const piiLog = newPiiLog();
  const sellerRecords = new Set<string>(config.anonymize.recommendedSellers.map((r) => (r.type === 'transcript' ? 't' : 'a') + r.no));
  for (const d of docs) {
    const rec = d.doc_type[0] + d.legacy_no;
    const keepNames = sellerRecords.has(rec);
    const recToks = new Set<string>();
    for (const f of ['question', 'text_original', 'text_clean', 'key_facts', 'context'] as const) {
      const v = d[f];
      if (v) d[f] = pii.scrub(v, f, rec, piiLog, recToks, keepNames);
    }
    d.terms = d.terms.map((t) => pii.scrub(t, 'terms', rec, piiLog, recToks, keepNames));
    auditConflicts.push(...[...(notNames.get(rec) ?? [])].filter((w) => recToks.has(w)).map((w) => `${rec}: ${w} (also part of a removed name)`));
    // the same name elsewhere in the SAME record (other field, other case, inflected) goes too
    for (const f of ['question', 'text_original', 'text_clean', 'key_facts', 'context'] as const) {
      const v = d[f];
      if (v && !keepNames) d[f] = pii.propagate(v, recToks, piiLog, rec, f);
    }
    d.terms = d.terms.map((t) => (keepNames ? t : pii.propagate(t, recToks, piiLog, rec, 'terms'))).filter((t) => t && !/^\[[^\]]*\]$/.test(t.trim()));
    d.text_clean = clean(d.text_clean);
    d.content_hash = sha256([d.doc_type, d.question ?? '', d.text_original].join('\u0001'));
  }
  // Names that were redacted as part of a pair (or as a private name) are not ordinary words: redact them in EVERY record
  // (e.g. a surname that appears alone elsewhere). Public / vocabulary tokens are already excluded from this set.
  const globalNames = new Set([...piiLog.redactedTokens].filter((t) => t.length >= 4));
  for (const d of docs) {
    if (sellerRecords.has(d.doc_type[0] + d.legacy_no)) continue; // explicit rule: recommended sellers stay as written
    for (const f of ['question', 'text_original', 'text_clean', 'key_facts', 'context'] as const) {
      const v = d[f];
      if (v) d[f] = pii.propagate(v, globalNames, piiLog, d.doc_type[0] + d.legacy_no, f, 'propagated_global');
    }
    d.terms = d.terms.map((t) => pii.propagate(t, globalNames, piiLog, d.doc_type[0] + d.legacy_no, 'terms', 'propagated_global')).filter((t) => t && !/^\[[^\]]*\]$/.test(t.trim()));
    d.text_clean = clean(d.text_clean);
    d.content_hash = sha256([d.doc_type, d.question ?? '', d.text_original].join('\u0001'));
  }
  // an exempt record must keep every occurrence: if any rule removed one, the word is (also) a name there and the
  // others must not stay behind the exemption
  for (const [at, before] of exemptWords) {
    const [key, stem] = at.split('|');
    const d = docs.find((x) => x.doc_type[0] + x.legacy_no === key)!;
    if (stemWords(d, stem).length < before) throw new Error(`pii-rules.json: notIn ${d.source_doc_id}: the word is also removed as part of a name in this record`);
  }
  // the same finding appears in text_original AND text_clean: one row per (record, kind, token)
  const seenLeft = new Set<string>();
  const piiLeftovers = piiLog.leftovers.filter((l) => { const k = l.record + '|' + l.kind + '|' + l.token; if (seenLeft.has(k)) return false; seenLeft.add(k); return true; });
  for (const e of piiLog.pairRecords.values()) {
    if (e.records.size >= 2 && !(piiRules.privatePairs ?? []).map((p) => p.toLowerCase().replace(/ё/g, 'е')).includes(e.first.token.toLowerCase().replace(/ё/g, 'е'))) piiLeftovers.push({ ...e.first, reason: 'redacted pair seen in ' + e.records.size + ' records: public expert? (add to publicTokens to keep)' });
  }
  // oracle: every token the rules removed (plus the owner's own list, if any) must be gone from every output field
  const oraclePath = join(dataDir, 'pii-oracle.txt');
  const oracleTokens = new Set<string>([...piiLog.redactedTokens].filter((t) => t.length >= 4));
  const ownerTokens = new Set<string>(); // the owner's list and private names: no occurrence is excused
  if (existsSync(oraclePath)) {
    for (const l of readFileSync(oraclePath, 'utf8').split(/\r?\n/)) if (l.trim().length >= 3) ownerTokens.add(l.trim().toLowerCase().replace(/ё/g, 'е'));
  }
  for (const t of ownerTokens) oracleTokens.add(t);
  const privateStems = piiRules.privateNames.map((p) => p.stem.toLowerCase().replace(/ё/g, 'е'));
  const excusable = (t: string) => !ownerTokens.has(t) && !privateStems.some((s) => t.startsWith(s));
  let oracleRemaining = 0;
  const oracleList: { record: string; token: string }[] = []; // LOCAL report only
  const oracleDocs = new Set<string>();
  for (const d of docs) {
    // a removed word that stands inside a protected phrase there («Руби» in a variety name) is not that name, and neither
    // is a word audited as a non-name in this record
    const audited = notNames.get(d.doc_type[0] + d.legacy_no);
    const exempt = [...(privateExempt.get(d.doc_type[0] + d.legacy_no) ?? [])];
    const words = new Set<string>();
    for (const s of [d.question, d.text_clean, d.key_facts, d.context, ...d.terms].filter(Boolean) as string[]) {
      const shielded = protectedRanges(s);
      for (const m of s.matchAll(/[\p{L}\p{N}]+/gu)) {
        const w = m[0].toLowerCase().replace(/ё/g, 'е');
        if (!ownerTokens.has(w) && audited?.has(w) && exempt.some((stem) => w.startsWith(stem))) continue;
        if (!excusable(w) || (!audited?.has(w) && !overlaps(shielded, m.index, m.index + m[0].length))) words.add(w);
      }
    }
    if (sellerRecords.has(d.doc_type[0] + d.legacy_no)) continue; // exempt by the explicit sellers rule
    for (const t of oracleTokens) if (words.has(t)) { oracleRemaining++; oracleDocs.add(d.doc_type[0] + d.legacy_no); oracleList.push({ record: d.doc_type[0] + d.legacy_no, token: t }); }
  }

  // ---- tags derived from the text (exact whole-token match, applied synonym groups only) ------------------------
  const normText = (s: string) => ' ' + s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  const exclude = new Set<string>(config.derivedTags.exclude);
  const matchers: { phrase: string; canonical: string; kind: 'variety' | 'rootstock' }[] = [];
  const seenPhrase = new Set<string>();
  for (const s of [...synonymsSeed, ...extraSynonyms]) {
    if ((s.entity_type !== 'variety' && s.entity_type !== 'rootstock') || exclude.has(s.canonical)) continue;
    for (const v of [s.canonical, ...s.variants]) {
      const phrase = normText(v);
      const letters = phrase.replace(/[^\p{L}]/gu, '').length;
      if (letters < config.derivedTags.minLetters || seenPhrase.has(phrase + s.canonical)) continue;
      seenPhrase.add(phrase + s.canonical);
      matchers.push({ phrase, canonical: s.canonical, kind: s.entity_type });
    }
  }
  const derivedCounts = new Map<string, number>();
  for (const d of docs) {
    // the document's own words: question + answer/fragment + summary (NOT the thread context of other commenters)
    const hay = normText([d.question, d.text_clean, d.key_facts].filter(Boolean).join(' '));
    const v = new Set<string>(); const r = new Set<string>();
    for (const m of matchers) if (hay.includes(m.phrase)) (m.kind === 'variety' ? v : r).add(m.canonical);
    d.varieties_derived = [...v].filter((x) => !d.varieties.includes(x)).sort();
    d.rootstocks_derived = [...r].filter((x) => !d.rootstocks.includes(x)).sort();
    [...d.varieties_derived, ...d.rootstocks_derived].forEach((c) => derivedCounts.set(c, (derivedCounts.get(c) ?? 0) + 1));
  }

  // ---- personal-data leak check ---------------------------------------------
  const own = new Set(config.anonymize.ownHandles.map((h) => h.toLowerCase()));
  const mentionRe = /@[\p{L}\p{N}_.\-]+/gu;
  let leftoverMentions = 0;
  const leftoverDocs: string[] = [];
  for (const d of docs) {
    const all = [d.question, d.text_original, d.text_clean, d.key_facts, d.context].join(' ');
    const left = (all.match(mentionRe) ?? []).filter((m) => !own.has(m.replace(/[.\-]+$/u, '').toLowerCase()));
    if (left.length) { leftoverMentions += left.length; leftoverDocs.push(`${d.doc_type} №${d.legacy_no}`); }
  }
  const handleSet = new Set(aRead.dropped.map((d) => (d['Автор вопроса'] ?? '').toLowerCase()).filter(Boolean));
  let handlesInOutput = 0;
  const blob = docs.map((d) => [d.question, d.text_original, d.key_facts, d.context].join(' ')).join('\n').toLowerCase();
  for (const h of handleSet) if (h.length > 3 && blob.includes(h)) handlesInOutput++;

  // ---- handbook section 14: contradictions -> disputes ------------------------
  const found: FoundDispute[] = [];
  const hbPath = join(dataDir, config.files.handbook);
  if (existsSync(hbPath)) {
    const lines = readFileSync(hbPath, 'utf8').split(/\r?\n/);
    const start = lines.findIndex((l) => /^###\s+Список противоречий/.test(l));
    if (start >= 0) {
      for (const l of lines.slice(start + 1)) {
        if (/^#{1,3}\s/.test(l)) break;
        if (!l.startsWith('|') || /^\|\s*(Тема|-+)/.test(l)) continue;
        const cells = l.split('|').slice(1, -1).map((c) => c.replace(/\\~/g, '~').trim());
        if (cells.length < 4) continue;
        const [topic, variants, sources, section] = cells;
        const nos: string[] = [];
        const vnos: string[] = [];
        for (const part of sources.split(';')) {
          if (/отв/.test(part)) {
            for (const m of part.matchAll(/№\s*(\d+)(?:\s*[–-]\s*(\d+))?/g)) {
              const a = Number(m[1]); const b = m[2] ? Number(m[2]) : a;
              for (let n = a; n <= Math.min(b, a + 50); n++) nos.push(String(n));
            }
          }
          for (const m of part.matchAll(/(?<![\p{L}\d])в(\d+)/gu)) vnos.push(m[1]);
        }
        const crop = /персик/i.test(topic) ? 'peach' : /груш/i.test(topic) ? 'pear' : config.defaults.crop;
        const vn = uniq(vnos);
        found.push({
          topic, crop, versions: [{ position: variants }],
          answer_nos: uniq(nos), video_nos: vn,
          video_ids: uniq(vn.map((n) => idByNo.get(n)).filter((x): x is string => !!x)), section,
        });
      }
    }
  }
  // the owner's review (publish / drop / status) and the narrowing of video references to the fragments in question
  const reviewPath = config.files.disputeReview ? join(dataDir, config.files.disputeReview) : null;
  const review = loadReview(reviewPath);
  const { disputes, links: disputeLinks, problems: disputeProblems } = reviewDisputes(found, review, docs);
  const answerNos = new Set(docs.filter((d) => d.doc_type !== 'transcript').map((d) => d.legacy_no));
  const disputeBadRefs = disputes.flatMap((d) => [
    ...d.answer_nos.filter((n) => !answerNos.has(n as string | null)).map((n) => `"${d.topic}": answer №${n}`),
    ...d.video_nos.filter((n) => !idByNo.has(n)).map((n) => `"${d.topic}": video №${n}`),
  ]);

  // ---- report ---------------------------------------------------------------
  const countType = (t: string) => docs.filter((d) => d.doc_type === t).length;
  const cropDist = new Map<string, number>();
  docs.forEach((d) => d.crops.forEach((c) => cropDist.set(c, (cropDist.get(c) ?? 0) + 1)));
  Object.assign(report, {
    source_id: id,
    counts: {
      csv_rows: { answers: aRead.rows.length, transcripts: tRead.rows.length, videos: vRead.rows.length },
      media_items: videos.length, shorts: videos.filter((v) => v.kind === 'short').length,
      answers: countType('answer'), author_comments: countType('author_comment'), transcripts: countType('transcript'),
      documents_total: docs.length, active: docs.filter((d) => !d.is_hidden).length,
      hidden_duplicates: docs.filter((d) => d.is_hidden).length, disputes: disputes.length,
    },
    near_duplicate_fragments: nearDuplicates,
    columns: checks,
    dropped_records: [],
    stable_ids: {
      rule: 'unique key = (source_id, source_doc_id): reply = comment id (lc=...), fragment = youtube_id@start_seconds; content_hash = change detection only',
      id_collisions: idCollisions,
      identical_text_pairs_both_kept: sameText,
    },
    duplicates: { cross_source: dupCross },
    empty_records: emptyRecords,
    broken_links: brokenLinks,
    videos: {
      merged_by_youtube_id: mergeLog,
      replies_relinked_to_merged_media: relinkedReplies,
      fragments_relinked_to_merged_media: relinkedFragments,
      unresolved_video_refs: unknownVideo,
      video_no_vs_link_conflicts: videoConflicts,
    },
    timestamps: {
      rule: 'moment link (t=) is authoritative; sheet clock cells are mm:ss shown as hh:mm:ss',
      start_differs_from_parsed_clock: timeMismatch.length, invalid: timeBad,
      reply_timestamps_converted_to_video_moment: timestampOnly,
    },
    normalization: {
      unmapped_categories: topEntries(unmappedCategories, 50),
      unmapped_cultures: topEntries(unmappedCultures, 50),
      general_culture: generalCulture,
      bad_dates: badDates,
      service_notes_removed_in: serviceNotes,
    },
    crops: {
      all_documents: Object.fromEntries(topEntries(cropDist, 20)),
      replies_by_detected_crop: Object.fromEntries(topEntries(cropCounts, 20)),
      reply_samples_20: cropSamples,
    },
    personal_data: {
      question_author_column: 'not imported',
      mentions_left_after_anonymization: leftoverMentions, docs_with_mentions_left: leftoverDocs,
      asker_names_scrubbed: {
        method: "name parts derived (in memory) from the dropped question_author handle; opening address phrase removed, other capitalized mentions replaced",
        replies_opening_address_removed: nameScrub.openings, mid_text_replacements: nameScrub.midReplacements,
        replies_touched: nameScrub.repliesTouched,
        name_like_openings_removed_by_general_rule: nameScrub.nameLikeOpenings, // audit list: names-review.csv (local only)
      },
      record_specific_redactions: redactionLog, // every rule must have hits > 0
      owner_corrections_applied: corrected.length,
      // their text changed: an approved dispute linking one is listed here for the owner to re-check
      corrected_records_in_approved_disputes: disputes.filter((x) => x.approved).flatMap((x) => corrected
        .filter((c) => (c.type === 'answer' ? x.answer_nos.map(String).includes(c.no) : docs.some((d) => d.doc_type === 'transcript' && d.legacy_no === c.no && x.fragment_ids.includes(d.source_doc_id))))
        .map((c) => `${x.topic}: ${c.type} №${c.no} ${c.field}`)),
      question_author_handles_found_in_output: handlesInOutput,
      author_phone_redacted_in_text_clean: phoneRedacted,
      phone_like_flagged_for_manual_review_not_masked: phoneFlagged,
    },
    context: {
      // a summary line is public: internal record numbers mean nothing there (a rank like «№1» also shows up: check by eye)
      summaries_citing_record_numbers: docs.filter((d) => !d.is_hidden && /№\s*\d/.test(d.key_facts ?? '')).map((d) => `${d.doc_type} №${d.legacy_no}`),
      author_comments_doc_type: authorComments,
      replies_without_thread_context_imported_as_is: noContext.length,
      empty_question_ids: docs.filter((d) => d.doc_type === 'answer' && !d.question).map((d) => d.legacy_no),
    },
    derived_tags: {
      rule: 'exact whole-token match through applied synonym groups (min letters in config, no fuzzy); stored apart from the sheet tags',
      docs_with_derived_variety: docs.filter((d) => d.varieties_derived.length).length,
      docs_with_sheet_variety: docs.filter((d) => d.varieties.length).length,
      docs_with_any_variety_after: docs.filter((d) => d.varieties.length || d.varieties_derived.length).length,
      docs_with_derived_rootstock: docs.filter((d) => d.rootstocks_derived.length).length,
      docs_with_any_rootstock_after: docs.filter((d) => d.rootstocks.length || d.rootstocks_derived.length).length,
      top_derived: Object.fromEntries(topEntries(derivedCounts, 25)),
    },
    short_replies: { low_info_excluded_from_ai_context: lowInfoList, short_but_kept_with_question: shortKept },
    disputes: { count: disputes.length, approved: disputes.filter((d) => d.approved).length, dropped: disputes.filter((d) => d.publication === 'dropped').length, unresolved_refs: disputeBadRefs, problems: disputeProblems, links: disputeLinks },
    synonym_candidates: { unmapped_entity_tokens_total: unmappedEntities.size, top: topEntries(unmappedEntities, 300) },
  });

  for (const [key, set] of notNames) {
    const own = docs.filter((d) => d.doc_type[0] + d.legacy_no === key).flatMap((d) => [d.question, d.text_clean, d.key_facts, d.context, ...d.terms]);
    const present = new Set([...own.join(' ').matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0].toLowerCase().replace(/ё/g, 'е')));
    auditStale.push(...[...set].filter((w) => !present.has(w)).map((w) => `${key}: ${w}`));
  }

  (report as any).pii = {
    audited_non_names_stale: auditStale, // record or word no longer found: review the entry
    audited_non_names_conflicts: auditConflicts, // listed words that are (part of) a name: removed anyway
    shielded_findings: new Set(piiLog.shielded.map((k) => k.record + '|' + k.token.toLowerCase())).size, // pii-shielded.csv (local)
    kept_rare_sentence_openers: new Set(piiLog.keptOpeners.map((k) => k.record + '|' + k.token.toLowerCase())).size,
    redacted_by_kind: piiLog.redacted, tokens_removed: piiLog.redactedTokens.size, leftovers_for_owner: piiLeftovers.length,
    oracle: { tokens_checked: oracleTokens.size, occurrences_still_present: oracleRemaining, records: oracleDocs.size, remaining: oracleList },
    speaker_roles_unknown_values: [...unknownSpeakers],
    recommended_seller_records: [...sellerRecords],
    private_rules_loaded: piiRules.privateNames.length, public_tokens_loaded: piiRules.publicTokens.length,
  };
  return { source: { id, ...config.source }, videos, docs, disputes, report, namesReview, piiLeftovers, piiKeptOpeners: piiLog.keptOpeners, piiShielded: piiLog.shielded, piiTokens: [...piiLog.redactedTokens, ...piiRules.publicTokens, ...piiRules.privateNames.map((p) => p.stem)], piiOracle: [...oracleTokens] };
}

/** Hashes of documents of OTHER prepared sources, for cross-source duplicate detection. */
export function loadOtherHashes(dataRoot: string, sourceId: string): Set<string> {
  const out = new Set<string>();
  if (!existsSync(dataRoot)) return out;
  for (const dir of readdirSync(dataRoot)) {
    if (dir === sourceId) continue;
    const f = join(dataRoot, dir, 'prepared', 'documents.jsonl');
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split('\n')) if (line) out.add(JSON.parse(line).content_hash);
  }
  return out;
}
