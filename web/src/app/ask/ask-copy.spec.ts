import { describe, expect, it } from 'vitest';
import {
  conditionalText,
  disputesAdvice,
  lowerFirst,
  missingLine,
  quotaHint,
  questionsWord,
  resetTime,
  sourcesLabel,
} from './ask-copy';

const quota = {
  user_remaining: 17,
  user_limit: 20,
  global_exhausted: false,
  resets_at: '2026-12-05T00:00:00Z',
};

describe('AI page copy', () => {
  it('uses Ukrainian plural forms of «питання»', () => {
    expect([1, 2, 4, 5, 11, 17, 21, 22, 25].map((n) => `${n} ${questionsWord(n)}`)).toEqual([
      '1 питання',
      '2 питання',
      '4 питання',
      '5 питань',
      '11 питань',
      '17 питань',
      '21 питання',
      '22 питання',
      '25 питань',
    ]);
  });

  it('shows the reset time in the given time zone', () => {
    expect(resetTime('2026-12-05T00:00:00Z', 'UTC')).toBe('00:00');
    expect(resetTime('2026-12-05T00:00:00Z', 'Europe/Kyiv')).toBe('02:00');
  });

  it('builds the quota hint only from the quota state', () => {
    expect(quotaHint(quota, 'UTC')).toBe('Сьогодні ще 17 питань');
    expect(quotaHint({ ...quota, user_remaining: 1 }, 'UTC')).toBe('Сьогодні ще 1 питання');
    expect(quotaHint({ ...quota, user_remaining: 0 }, 'UTC')).toBe(
      'Питання на сьогодні закінчились. Нові будуть о 00:00.',
    );
    expect(quotaHint({ ...quota, global_exhausted: true }, 'UTC')).toBe(
      'Сьогодні AI-відповіді закінчились для всіх. Нові будуть о 00:00.',
    );
  });
});

describe('sourcesLabel (source chip, uk plurals, no bare numbers)', () => {
  it('says «джерело» for one and counts the rest', () => {
    expect(sourcesLabel(1)).toBe('джерело');
    expect(sourcesLabel(2)).toBe('2 джерела');
    expect(sourcesLabel(4)).toBe('4 джерела');
    expect(sourcesLabel(5)).toBe('5 джерел');
    expect(sourcesLabel(11)).toBe('11 джерел');
    expect(sourcesLabel(21)).toBe('21 джерело');
    expect(sourcesLabel(22)).toBe('22 джерела');
  });
});

describe('structured block copy', () => {
  it('words a conditional value as «[значення], якщо [умова]»', () => {
    expect(conditionalText('Дозріває рано.', 'на ВСЛ-2')).toBe('Дозріває рано, якщо на ВСЛ-2.');
    expect(conditionalText('Дозріває рано', ' у Криму ')).toBe('Дозріває рано, якщо у Криму.');
    expect(conditionalText('Чи дозріває?', 'на ВСЛ-2')).toBe('Чи дозріває, якщо на ВСЛ-2?');
  });

  it('does not repeat «якщо» and drops the final punctuation of the condition', () => {
    expect(conditionalText('Дозріває рано.', 'якщо тепло.')).toBe('Дозріває рано, якщо тепло.');
    expect(conditionalText('Созревает рано.', 'Если тепло!')).toBe('Созревает рано, якщо тепло.');
    expect(conditionalText('Дозріває рано.', 'Якщо, тепло…')).toBe('Дозріває рано, якщо тепло.');
    expect(conditionalText('Дозріває рано.', ' якщо ')).toBe('Дозріває рано.');
    expect(conditionalText('Дозріває рано.', 'якщось')).toBe('Дозріває рано, якщо якщось.');
  });

  it('moves an ellipsis or repeated punctuation of the claim after the condition', () => {
    expect(conditionalText('Дозріває рано...', 'тепло')).toBe('Дозріває рано, якщо тепло...');
    expect(conditionalText('Дозріває рано…', 'тепло')).toBe('Дозріває рано, якщо тепло…');
    expect(conditionalText('Дозріває рано?!', 'тепло')).toBe('Дозріває рано, якщо тепло?!');
    expect(conditionalText('Дозріває рано,', 'тепло')).toBe('Дозріває рано, якщо тепло.');
  });

  it('lowercases a label for a running list, but not an abbreviation', () => {
    expect(['Плід', 'S-алелі', 'Урожайність', 'ВСЛ', 'K2O'].map(lowerFirst)).toEqual([
      'плід',
      'S-алелі',
      'урожайність',
      'ВСЛ',
      'K2O',
    ]);
    expect(missingLine(['Плід', 'S-алелі', 'Урожайність'])).toBe(
      'Немає даних про: плід, S-алелі, урожайність.',
    );
  });

  it('words the advice by the number of sources', () => {
    expect(disputesAdvice(1)).toBe('Відкрийте джерело й вирішіть самі.');
    expect(disputesAdvice(2)).toBe('Відкрийте обидва джерела й вирішіть самі.');
    expect(disputesAdvice(3)).toBe('Відкрийте усі джерела й вирішіть самі.');
  });
});
