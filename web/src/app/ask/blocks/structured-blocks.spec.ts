import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { fixtures } from '@ui-catalog/fixtures';
import type { AskResponse, BlockProps } from '@ui-catalog/schemas';
import { beforeEach, describe, expect, it } from 'vitest';
import { AnswerView } from '../answer-view';

@Component({
  imports: [AnswerView],
  template: `<gdb-answer-view [response]="response()" />`,
})
class Host {
  readonly response = signal<AskResponse>(fixtures.answer as AskResponse);
}

const render = async (response: AskResponse) => {
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.response.set(structuredClone(response));
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
};
const all = (el: Element, testid: string) => [...el.querySelectorAll(`[data-testid="${testid}"]`)];
const chipLabels = (el: Element) => all(el, 'source-chip').map((c) => c.textContent?.trim());
const clone = <T>(r: T) => structuredClone(r) as AskResponse;

describe('structured blocks', () => {
  beforeEach(() => TestBed.resetTestingModule());

  describe('variety_card', () => {
    it('shows the variety, one row per known attribute, and collapses not_found into one line', async () => {
      const el = await render(fixtures.variety_card as AskResponse);
      const card = el.querySelector('[data-view="variety_card"]')!;
      expect(card.querySelector('h2')?.textContent).toBe('Сорт А');
      const rows = all(card, 'attribute');
      expect(rows.map((r) => r.getAttribute('data-key'))).toEqual([
        'ripening',
        'pollinators',
        'cracking',
      ]);
      expect(rows[0].querySelector('dt')?.textContent).toBe('Строк дозрівання');
      expect(card.querySelector('[data-testid="missing"]')?.textContent?.trim()).toBe(
        'Немає даних про: плід, S-алелі.',
      );
      expect(card.textContent).not.toMatch(/confirmed|conditional|disputed|not_found/);
    });

    it('words a conditional value as «…, якщо [умова]» with its chip', async () => {
      const el = await render(fixtures.variety_card as AskResponse);
      const row = el.querySelector('[data-key="pollinators"]')!;
      expect(row.querySelector('[data-testid="claim"]')?.textContent).toContain(
        'Заглушка твердження c2, якщо умова-заглушка.',
      );
      expect(row.textContent).not.toContain('(умова-заглушка)');
      expect(chipLabels(row)).toEqual(['джерело']);
    });

    it('shows a disputed value as a soft note with every version and its chip', async () => {
      const el = await render(fixtures.variety_card as AskResponse);
      const note = el.querySelector('[data-key="cracking"] [data-testid="disputed"]')!;
      expect(note.textContent).toContain('Джерела кажуть різне:');
      expect(all(note, 'claim')).toHaveLength(2);
      expect(chipLabels(note)).toEqual(['джерело', 'джерело']);
    });

    it('has no «Немає даних» line when every attribute is known', async () => {
      const r = clone(fixtures.variety_card);
      const p = r.blocks[0].props as BlockProps<'variety_card'>;
      p.attributes = p.attributes.filter((a) => a.status !== 'not_found');
      const el = await render(r);
      expect(el.querySelector('[data-testid="missing"]')).toBeNull();
    });
  });

  describe('comparison', () => {
    it('puts subjects in columns, rows by label, conditions above, «—» for a subject without data', async () => {
      const el = await render(fixtures.comparison as AskResponse);
      const block = el.querySelector('[data-view="comparison"]')!;
      expect([...block.querySelectorAll('thead th')].map((t) => t.textContent?.trim())).toEqual([
        'Сорт А',
        'Сорт Б',
      ]);
      expect(block.querySelector('[data-testid="context"]')?.textContent?.trim()).toBe(
        'Умови: Підщепа-заглушка',
      );
      const rows = all(block, 'row');
      expect(rows.map((r) => r.querySelector('th')?.textContent?.trim())).toEqual([
        'Строк дозрівання',
        'Вільний рядок',
      ]);
      const cells = all(rows[1], 'cell');
      expect(cells[0].textContent).toContain('Заглушка твердження c3.');
      expect(cells[1].textContent).toContain('—');
      expect(cells[1].querySelector('.sr-only')?.textContent).toBe('немає даних');
      expect(block.querySelector('[role="region"]')?.getAttribute('aria-label')).toBe(
        'Сорт А / Сорт Б',
      );
    });

    it('keeps the column order of subjects when a row lists cells in another order or skips one', async () => {
      const r = clone(fixtures.comparison);
      const p = r.blocks[0].props as BlockProps<'comparison'>;
      p.rows[0].cells.reverse();
      p.rows[1].cells = [p.rows[1].cells[0]];
      const el = await render(r);
      const rows = all(el, 'row');
      expect(all(rows[0], 'cell').map((c) => c.textContent?.includes('c1'))).toEqual([true, false]);
      expect(all(rows[1], 'cell')).toHaveLength(2);
      expect(all(rows[1], 'cell')[1].textContent).toContain('—');
    });
  });

  describe('value_list', () => {
    it('lists each value with its claims and chips', async () => {
      const el = await render(fixtures.value_list as AskResponse);
      const block = el.querySelector('[data-view="value_list"]')!;
      expect(block.querySelector('h2')?.textContent).toBe('Запилювачі');
      const items = all(block, 'item');
      expect(items.map((i) => i.querySelector('p')?.textContent)).toEqual(['Сорт Б', 'Сорт В']);
      expect(chipLabels(block)).toEqual(['джерело', 'джерело']);
    });
  });

  describe('disputes', () => {
    it('shows the topic, every position with its chip, no verdict, and the advice', async () => {
      const el = await render(fixtures.disputes as AskResponse);
      const block = el.querySelector('[data-view="disputes"]')!;
      expect(block.querySelector('h2')?.textContent).toBe('Тема-заглушка');
      expect(block.querySelector('.note')?.textContent).toContain('Джерела кажуть різне:');
      expect(all(block, 'position')).toHaveLength(2);
      expect(chipLabels(block)).toEqual(['джерело', 'джерело']);
      expect(block.querySelector('[data-testid="advice"]')?.textContent).toBe(
        'Відкрийте обидва джерела й вирішіть самі.',
      );
    });

    it('counts different sources, not positions', async () => {
      const advice = async (sourceIds: number[][]) => {
        TestBed.resetTestingModule();
        const r = clone(fixtures.disputes);
        r.claims[1].source_ids = sourceIds[0];
        r.claims[2].source_ids = sourceIds[1];
        const el = await render(r);
        return el.querySelector('[data-testid="advice"]')?.textContent;
      };
      expect(await advice([[101], [101]])).toBe('Відкрийте джерело й вирішіть самі.');
      expect(await advice([[101, 102], [102]])).toBe('Відкрийте обидва джерела й вирішіть самі.');
      expect(await advice([[101, 102], [103]])).toBe('Відкрийте усі джерела й вирішіть самі.');
    });
  });

  it('renders model text in structured blocks as text, never as HTML', async () => {
    const r = clone(fixtures.comparison);
    const p = r.blocks[0].props as BlockProps<'comparison'>;
    p.rows[1].label = '<img src=x>';
    r.claims[0].text = '<b>жирний</b>';
    const el = await render(r);
    expect(el.querySelector('[data-view="comparison"] img, [data-view="comparison"] b')).toBeNull();
    expect(el.textContent).toContain('<b>жирний</b>');
  });
});
