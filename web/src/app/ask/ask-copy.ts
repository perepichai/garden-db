import type { Quota } from '@ui-catalog/schemas';

// Ukrainian UI copy of the AI page (CLAUDE.md «Agentic UI v1» → «UI copy»). Every number comes from the quota state
// returned with the answer, never from a literal.

const plural = new Intl.PluralRules('uk');
const QUESTION_FORMS: Record<string, string> = {
  one: 'питання',
  few: 'питання',
  many: 'питань',
  other: 'питання',
};

/** «питання» / «питань» for a count (1 питання, 3 питання, 5 питань, 21 питання). */
export const questionsWord = (n: number): string => QUESTION_FORMS[plural.select(n)] ?? 'питання';

/** `resets_at` (ISO, UTC) → «HH:MM» in the browser's time zone. */
export const resetTime = (iso: string, timeZone?: string): string =>
  new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone }).format(
    new Date(iso),
  );

export const USER_LIMIT = (time: string): string =>
  `Питання на сьогодні закінчились. Нові будуть о ${time}.`;
export const GLOBAL_LIMIT = (time: string): string =>
  `Сьогодні AI-відповіді закінчились для всіх. Нові будуть о ${time}.`;

/** The message above the fallback search when a limit is reached: the limit text + what is shown instead. */
export const limitFallback = (limitText: string): string =>
  `${limitText} А поки ось матеріали за вашим запитом.`;
export const AI_UNAVAILABLE =
  'Зараз не вдалося отримати відповідь. Ось матеріали за вашим запитом.';

/** The hint under the field: «Сьогодні ще N питань», or the limit text once nothing is left. */
export const quotaHint = (q: Quota, timeZone?: string): string => {
  const time = resetTime(q.resets_at, timeZone);
  if (q.global_exhausted) return GLOBAL_LIMIT(time);
  if (q.user_remaining <= 0) return USER_LIMIT(time);
  return `Сьогодні ще ${q.user_remaining} ${questionsWord(q.user_remaining)}`;
};

const SOURCE_FORMS: Record<string, string> = {
  one: 'джерело',
  few: 'джерела',
  many: 'джерел',
  other: 'джерела',
};

/** The source chip label: «джерело» for one, else «2 джерела» / «5 джерел» / «21 джерело». No bare numbers. */
export const sourcesLabel = (n: number): string =>
  n === 1 ? 'джерело' : `${n} ${SOURCE_FORMS[plural.select(n)] ?? 'джерела'}`;

// ---- structured blocks (variety_card, comparison, value_list, disputes) -----------------------------------------------

/**
 * A conditional value: «[значення], якщо [умова]». The condition loses its own leading «якщо» / «если» and final
 * punctuation (no «якщо якщо»); the claim's final punctuation («.», «?», «...», «…») moves after the condition. In a
 * claim of several sentences the condition lands on the last one (TODO(PR 11): the prompt must prevent this).
 */
export const conditionalText = (text: string, qualifier: string): string => {
  const condition = qualifier
    .trim()
    .replace(/^(?:якщо|если)(?=[\s,:]|$)[\s,:]*/iu, '')
    .replace(/[\s.,;:!?…]+$/u, '');
  if (!condition) return text.trim();
  const [, body, end] = /^(.*?)[\s,;:]*([.!?…]*)$/su.exec(text.trim())!;
  return `${body}, якщо ${condition}${end || '.'}`;
};

/** «Плід» → «плід» for a running list; «S-алелі» stays (the second character is not a lowercase letter). */
export const lowerFirst = (label: string): string =>
  /^\p{Lu}\p{Ll}/u.test(label) ? label[0].toLocaleLowerCase('uk') + label.slice(1) : label;

/** The one line at the bottom of a variety card: «Немає даних про: плід, S-алелі, урожайність.» */
export const missingLine = (labels: readonly string[]): string =>
  `Немає даних про: ${labels.map(lowerFirst).join(', ')}.`;

export const DISPUTED = 'Джерела кажуть різне:';

/** A settled dispute: never worded as an open conflict. */
export const CLARIFIED = {
  resolved: 'Уточнено автором:',
  conditional: 'Залежить від умов:',
} as const;

/**
 * Under a disputes block: «Відкрийте обидва джерела й вирішіть самі.» The number is of DIFFERENT sources cited by the
 * positions (not of positions): one → «джерело», two → «обидва джерела», more → «усі джерела».
 */
export const disputesAdvice = (sources: number): string => {
  const what = sources === 1 ? 'джерело' : sources === 2 ? 'обидва джерела' : 'усі джерела';
  return `Відкрийте ${what} й вирішіть самі.`;
};
