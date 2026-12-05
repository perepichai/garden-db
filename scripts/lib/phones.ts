// Which digit groups in a text are phone numbers. Privacy comes first: a broad candidate (9-14 digits across spaces,
// dashes, dots and brackets) IS a phone unless the WHOLE of it reads as one of a few narrow other things: dates, a
// rising range of round prices, or an evenly stepped series of sizes. Numbers in the usual Ukrainian / international
// spellings are found on their own as well, so a date or a price next to them cannot hide them.

const CANDIDATE = /(?<![\d])(?:\+?\d{1,3}[\s\-.()]*)?(?:\(?\d{2,4}\)?[\s\-.]*){2,5}\d{2,4}(?![\d])/g;
// 0XX plus seven digits (with an optional 38 / 8 in front), and +380… / +7…
const ANCHORED = [
  /(?<!\d)(?:(?:\+\s?38|38|8)[\s\-.]*)?\(?0[1-9]\d\)?(?:[\s\-.]*\d){7}(?!\d)/g,
  /(?<!\d)\+\s?(?:380|7)(?:[\s\-.()]*\d){9,10}(?!\d)/g,
];
const WHOLE_DATE = /^\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}$/;
const SHORT_RANGE = /^\d{1,5}\s*[–-]\s*\d{1,5}$/;

// day.month, optionally «day-day.month» and a year (two digits only when attached by a dot)
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const DATE = String.raw`(?:${DAY}\s*[–—-]+\s*)?${DAY}\s*\.\s*(?:0[1-9]|1[0-2])(?!\d)(?:\.?\s*(?:19|20)\d\d(?!\d)|\.\d\d(?!\d|\.\d))?`;
const DATES = String.raw`${DATE}(?:[\s.]*[–—,;-][\s.,;–—-]*${DATE})*`;
const ONLY_DATES = new RegExp(`^${DATES}$`);
// dates, possibly after ONE short number closed by a dash or a bracket (the tail of a designation or an allele)
const NUMBER_AND_DATES = new RegExp(String.raw`^(?:[1-9]\d{0,2}\s*[)–—-][\s.)–—-]*)?${DATES}$`);
const AMOUNT = String.raw`([1-9]\d{0,2}(?: \d{3})+|[1-9]\d{2,7})`; // plain, or grouped by thousands
const AMOUNTS = new RegExp(String.raw`^${AMOUNT}\s*[–—-]+\s*${AMOUNT}$`);

// «1 050 000 - …»: what looks like 0XX there is the thousands group of an amount (the broad candidate still sees it)
const isAmountTail = (text: string, at: number, token: string) =>
  /^0\d\d 000\s*[–—-]+\s*\d/.test(token) && /(?<![\d.])[1-9]\d{0,2} $/.test(text.slice(0, at));

const digitsOf = (s: string) => s.replace(/\D/g, '').length;

function isRoundRange(s: string): boolean {
  const m = s.match(AMOUNTS);
  if (!m) return false;
  const [a, b] = [m[1], m[2]].map((x) => x.replace(/ /g, ''));
  return a.endsWith('00') && b.endsWith('00') && b.length - a.length <= 1 && Number(a) < Number(b);
}

function isSizeSeries(s: string): boolean {
  const g = s.split(/\s*[–—-]+\s*/);
  if (g.length < 4 || !g.every((x) => /^[1-9]\d{1,2}$/.test(x) && x.length === g[0].length)) return false;
  const step = Number(g[1]) - Number(g[0]);
  return step > 0 && g.every((x, i) => i === 0 || Number(x) - Number(g[i - 1]) === step);
}

const isSomethingElse = (s: string) =>
  WHOLE_DATE.test(s) || SHORT_RANGE.test(s) || NUMBER_AND_DATES.test(s) || isRoundRange(s) || isSizeSeries(s);

export interface PhoneSpan { s: number; e: number; token: string }

export function findPhones(text: string): PhoneSpan[] {
  const anchored = ANCHORED.flatMap((re) => [...text.matchAll(re)].filter((m) => !isAmountTail(text, m.index, m[0]))
    .map((m) => ({ s: m.index, e: m.index + m[0].length })));
  const spans = [...anchored];
  for (const m of text.matchAll(CANDIDATE)) {
    const token = m[0].trim();
    let s = m.index;
    const e = s + token.length;
    // owner rule: fewer than 9 digits is NEVER a phone (dates, ranges, prices, sizes)
    const digits = digitsOf(token);
    if (digits < 9 || digits > 14 || isSomethingElse(token)) continue;
    // dates standing in front of a number that was found on its own stay in the text
    const inner = anchored.find((a) => a.s > s && a.s < e && ONLY_DATES.test(text.slice(s, a.s).replace(/[\s.(–—-]+$/, '')));
    if (inner) s = inner.s;
    spans.push({ s, e });
  }
  const merged: { s: number; e: number }[] = [];
  for (const x of spans.sort((a, b) => a.s - b.s || b.e - a.e)) {
    const last = merged.at(-1);
    if (last && x.s < last.e) last.e = Math.max(last.e, x.e);
    else merged.push({ ...x });
  }
  return merged.map((x) => ({ ...x, token: text.slice(x.s, x.e) }));
}
