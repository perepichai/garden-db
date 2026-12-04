import { fixtures } from '@ui-catalog/fixtures';
import type { Block } from '@ui-catalog/schemas';
import { describe, expect, it } from 'vitest';
import { previewBlock } from './answer-preview';

const first = (blocks: readonly unknown[]) => blocks[0] as Block;

describe('previewBlock (simple card until the structured block components)', () => {
  it('titles structured blocks and collects their claims once, in order', () => {
    expect(previewBlock(first(fixtures.variety_card.blocks))).toEqual({
      view: 'variety_card',
      title: 'Сорт А',
      claimIds: ['c1', 'c2', 'c3', 'c4'],
    });
    expect(previewBlock(first(fixtures.comparison.blocks)).title).toBe('Сорт А / Сорт Б');
    expect(previewBlock(first(fixtures.value_list.blocks)).title).toBe('Запилювачі');
    expect(previewBlock(fixtures.disputes.blocks[1] as Block).title).toBe(
      'Джерела кажуть різне: Тема-заглушка',
    );
  });
});
