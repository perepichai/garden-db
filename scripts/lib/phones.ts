// Which digit groups in a text are phone numbers. A broad candidate (9-14 digits across spaces, dashes, dots and
// brackets) is a phone unless it reads as something else: dates, price / size ranges and series, or the number inside
// a variety or rootstock designation. A candidate that starts like a phone number is always one.

const CANDIDATE = /(?<![\d])(?:\+?\d{1,3}[\s\-.()]*)?(?:\(?\d{2,4}\)?[\s\-.]*){2,5}\d{2,4}(?![\d])/g;
const WHOLE_DATE = /^\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}$/;
const SHORT_RANGE = /^\d{1,5}\s*[–-]\s*\d{1,5}$/;
// «+…», a trunk or country prefix followed by an operator code, or nine digits written together
const PHONE_START = /(?<!\d)(?:\+\s?\d|\(?0\d{2,}|8[\s\-.]*\(?\s*[09]\d{2}|380[\s-]?\(?(?:39|50|6[3678]|73|9\d)|\d{9,})/g;
// day.month, with or without spaces around the dot
const DAY_MONTH = /(?<!\d)(?:0?[1-9]|[12]\d|3[01])\s*\.\s*(?:0[1-9]|1[0-2])(?!\d)/;
const NUMBER = String.raw`(\d{1,3}(?: \d{3})+|\d{1,8})`; // plain, or grouped by thousands
const RANGE = new RegExp(String.raw`^${NUMBER}\s*[–—-]\s*${NUMBER}$`);

const digitsOf = (s: string) => s.replace(/\D/g, '').length;

/** True when the digits read as dates, a range of two comparable numbers, or a rising series of sizes. */
function readsAsOtherThing(s: string): boolean {
  if (DAY_MONTH.test(s)) return true;
  const range = s.match(RANGE);
  if (range && Math.abs(digitsOf(range[1]) - digitsOf(range[2])) <= 1) return true;
  const series = s.split(/\s*[–—-]\s*/);
  return series.length >= 3 && series.every((g) => /^\d{2,4}$/.test(g) && g.length === series[0].length) &&
    series.every((g, i) => i === 0 || Number(g) >= Number(series[i - 1]));
}

/** Where the phone number begins inside a candidate, or -1 when it is not one. */
function phoneOffset(s: string): number {
  for (const m of s.matchAll(PHONE_START)) {
    if (digitsOf(s.slice(m.index)) < 9) continue;
    // digits before it stay only when they are clearly something else (a date in front of a number)
    return m.index === 0 || !readsAsOtherThing(s.slice(0, m.index).replace(/[\s\-.(]+$/, '')) ? 0 : m.index;
  }
  return readsAsOtherThing(s) ? -1 : 0;
}

export interface PhoneSpan { s: number; e: number; token: string }

/** `isDesignationWord`: a vocabulary word that may carry a number («<word> - 280»). */
export function findPhones(text: string, isDesignationWord: (word: string) => boolean = () => false): PhoneSpan[] {
  const out: PhoneSpan[] = [];
  for (const m of text.matchAll(CANDIDATE)) {
    let s = m.index;
    let token = m[0].trim();
    const before = text.slice(Math.max(0, s - 24), s).match(/(\p{L}+)\s*[-–—]\s*$/u)?.[1];
    if (before && !/^[+(0]/.test(token) && isDesignationWord(before)) {
      const number = token.match(/^\d{1,4}(?!\d)[\s\-.)]*/)?.[0] ?? '';
      s += number.length;
      token = token.slice(number.length);
    }
    // owner rule: fewer than 9 digits is NEVER a phone (dates, ranges, prices, sizes)
    const digits = digitsOf(token);
    if (digits < 9 || digits > 14 || WHOLE_DATE.test(token) || SHORT_RANGE.test(token)) continue;
    const at = phoneOffset(token);
    if (at >= 0) out.push({ s: s + at, e: s + token.length, token: token.slice(at) });
  }
  return out;
}
