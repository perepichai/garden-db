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
