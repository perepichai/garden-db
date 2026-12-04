import { fixtures } from '@ui-catalog/fixtures';
import { describe, expect, it } from 'vitest';
import { previewBlocks } from './answer-preview';

describe('previewBlocks (simple view until the block components)', () => {
  it('lists the claims of an answer block in order', () => {
    const [b] = previewBlocks(fixtures.answer);
    expect(b.view).toBe('answer');
    expect(b.title).toBeNull();
    expect(b.claims.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('titles structured blocks and collects their claims once', () => {
    expect(previewBlocks(fixtures.variety_card)[0]).toMatchObject({ title: 'Сорт А' });
    expect(previewBlocks(fixtures.variety_card)[0].claims.map((c) => c.id)).toEqual([
      'c1',
      'c2',
      'c3',
      'c4',
    ]);
    expect(previewBlocks(fixtures.comparison)[0].title).toBe('Сорт А / Сорт Б');
    expect(previewBlocks(fixtures.value_list)[0].title).toBe('Запилювачі');
    expect(previewBlocks(fixtures.disputes)[1].title).toBe('Джерела кажуть різне: Тема-заглушка');
  });

  it('leaves not_found to the page', () => {
    expect(previewBlocks(fixtures.not_found)).toEqual([]);
  });
});
