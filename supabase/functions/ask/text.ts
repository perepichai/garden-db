// Text rules applied to everything the model writes. Pure.
import { aiConfig } from '../_shared/ai.config.ts';

/** Plain text: no markup, links, source markers or control characters. */
export const plainText = (s: string): string =>
  s
    .normalize('NFC')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // markdown link -> its text
    .replace(/<\/?[a-zA-Z!][^>]*>/g, ' ') // HTML tags (not «< 5 °C»)
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\[\s*(?:S|n=)?\d+(?:\s*,\s*\d+)*\s*\]/g, ' ') // [1], [2, 3]
    .replace(/[*`_#]{2,}|`/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ue000-\ue001]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

/**
 * Lower-case words. A decimal number stays ONE word («2.2» = «2,2»), so the rootstock «ВСЛ-2» is not found inside
 * «ВСЛ-2.2»; «ВСЛ-2, 2 роки» is still «всл», «2», «2».
 */
export const words = (s: string): string[] =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/(\d),(?=\d)/g, '$1.')
    .split(/[^\p{L}\p{N}.]+|(?<!\d)\.|\.(?!\d)/u)
    .filter(Boolean);

/** True when the claim repeats a long run of words of a source: the public site does not reproduce the materials. */
export const copiesSource = (claim: string, sources: readonly string[], run: number = aiConfig.ask.maxVerbatimWords): boolean => {
  const c = words(claim);
  if (c.length < run) return false;
  const texts = sources.map((s) => ` ${words(s).join(' ')} `);
  for (let i = 0; i + run <= c.length; i++) {
    const piece = ` ${c.slice(i, i + run).join(' ')} `;
    if (texts.some((t) => t.includes(piece))) return true;
  }
  return false;
};

const CONTACT_PATTERNS: RegExp[] = [
  /(?<![\p{L}\p{N}])@[\p{L}\p{N}_.-]{3,}/u, // handle
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/u, // e-mail
  // phone, UA: 0XX or +38 0XX, any grouping with spaces, brackets and hyphens (no dots: «03.06–08.06.2024» is a date)
  /(?<!\d)(?:\+?[\s(]*3[\s(]*8[\s().-]*)?0\)?[\s(-]*[3-9](?:[\s()-]*\d){8}(?!\d)/u,
  /(?<!\d)0\d{2}\.\d{3}\.\d{2}\.\d{2}(?!\d)/u, // phone with dots
  /\+(?:[\s().-]*\d){10,15}(?!\d)/u, // any international number written with «+»
  /(?<!\d)[78][\s(-]*9\d{2}(?:[\s()-]*\d){7}(?!\d)/u, // 8 9XX / 7 9XX
];
const NAME_PATTERNS: RegExp[] = [
  ...CONTACT_PATTERNS,
  /\p{Lu}\p{Ll}+(?:ович|йович|евич|євич|івна|ївна|овна|евна|ична)(?:а|у|ем|ом|ы|и|е|і)?(?![\p{L}])/u, // patronymic
];

/** The generic name check on the output: it only FLAGS (ai_log.name_flag); nothing is rewritten. */
export const nameFlag = (texts: readonly string[]): boolean => texts.some((t) => NAME_PATTERNS.some((p) => p.test(t)));

/** Contact details a user may type into a question are removed before it is logged. */
export const scrubForLog = (s: string): string =>
  CONTACT_PATTERNS.reduce((t, p) => t.replace(new RegExp(p.source, `${p.flags}g`), '…'), s);
