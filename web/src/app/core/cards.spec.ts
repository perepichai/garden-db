import { describe, expect, it } from 'vitest';
import { clock, dateLabel, toCard, typeLabel } from './cards';
import { SearchRow } from './search.model';

const row = (over: Partial<SearchRow> = {}): SearchRow => ({
  id: 7,
  source_id: 's',
  source_name: 'Джерело',
  doc_type: 'answer',
  url: 'https://www.youtube.com/watch?v=abc&t=5s',
  media_youtube_id: 'abc',
  media_title: 'Відео',
  timestamp_start: 125,
  timestamp_end: 130,
  doc_date: '2026-03-01',
  date_approx: true,
  crops: ['sweet_cherry'],
  categories: [],
  varieties: ['Summit'],
  rootstocks: ['ВСЛ-2'],
  low_info: false,
  snippet: 'Про Саммит коротко',
  snippet_kind: 'summary',
  ...over,
});

describe('card formatting', () => {
  it('formats time, date and type', () => {
    expect(clock(125)).toBe('2:05');
    expect(clock(0)).toBe('0:00');
    expect(clock(null)).toBe('');
    expect(dateLabel('2026-03-01', true)).toBe('≈03.2026');
    expect(dateLabel('2026-03-01', false)).toBe('03.2026');
    expect(dateLabel(null, false)).toBe('');
    expect(typeLabel('answer')).toBe('Відповідь автора');
    expect(typeLabel('transcript')).toBe('Фрагмент відео');
    expect(typeLabel('note')).toBe('note');
  });
});

describe('toCard', () => {
  it('builds the view-model once per result', () => {
    const c = toCard(row());
    expect(c).toMatchObject({
      id: 7,
      source: 'Джерело',
      kind: 'Відповідь автора',
      date: '≈03.2026',
      title: 'Відео',
      time: '2:05',
      hasSummary: true,
      tags: ['Summit', 'ВСЛ-2'],
      href: 'https://www.youtube.com/watch?v=abc&t=5s',
    });
    expect(c.segments.filter((s) => s.mark).map((s) => s.text)).toEqual(['Саммит']);
  });

  it('marks an empty summary so the card hides the «коротко» line', () => {
    expect(toCard(row({ snippet: '' })).hasSummary).toBe(false);
    expect(toCard(row({ snippet: '  ' })).hasSummary).toBe(false);
  });

  it('never exposes a non-https link', () => {
    expect(toCard(row({ url: 'javascript:alert(1)' })).href).toBeNull();
    expect(toCard(row({ url: 'http://example.com' })).href).toBeNull();
    expect(toCard(row({ url: null })).href).toBeNull();
  });
});
