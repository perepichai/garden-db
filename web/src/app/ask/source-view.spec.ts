import { fixtures } from '@ui-catalog/fixtures';
import type { SourceRef } from '@ui-catalog/schemas';
import { describe, expect, it } from 'vitest';
import { sourceDate, toSourceView } from './source-view';

const [video, reply, bare] = fixtures.variety_card.sources as SourceRef[];

describe('toSourceView («Звідки це» rows)', () => {
  it('shows a video moment with «Дивитися з» and the summary', () => {
    expect(toSourceView(video)).toEqual({
      id: 101,
      title: 'Тестове відео 101',
      meta: 'Тестове джерело · Фрагмент відео · ≈03.2024',
      summary: 'Заглушка: короткий підсумок запису 101.',
      href: 'https://example.org/media/101?t=754',
      linkText: 'Дивитися з 12:34',
    });
  });

  it('uses the source-neutral link text without a moment', () => {
    expect(toSourceView(reply)).toMatchObject({
      meta: 'Тестове джерело · Відповідь автора · ≈03.2024',
      linkText: 'Відкрити оригінал ↗',
    });
  });

  it('keeps a source without a summary or date (no «Коротко:», no empty date)', () => {
    expect(toSourceView(bare)).toMatchObject({
      summary: null,
      meta: 'Тестове джерело · Фрагмент відео',
    });
    expect(toSourceView({ ...bare, summary: '  ' }).summary).toBeNull();
  });

  it('never exposes a non-https link', () => {
    expect(toSourceView({ ...video, url: 'http://example.org/x' }).href).toBeNull();
  });

  it('formats an ISO date like the search cards and keeps a formatted one', () => {
    expect(sourceDate({ ...video, date: '2024-03-01', date_approx: false })).toBe('03.2024');
    expect(sourceDate({ ...video, date: '2024-03-01', date_approx: true })).toBe('≈03.2024');
    expect(sourceDate({ ...video, date: '03.2024', date_approx: false })).toBe('03.2024');
  });
});
