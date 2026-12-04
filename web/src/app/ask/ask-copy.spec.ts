import { describe, expect, it } from 'vitest';
import { quotaHint, questionsWord, resetTime } from './ask-copy';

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
