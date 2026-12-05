import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { fixtures } from '@ui-catalog/fixtures';
import type { AskResponse } from '@ui-catalog/schemas';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnswerView } from './answer-view';
import { blockRegistry } from './blocks/registry';

// jsdom has no modal <dialog>: a minimal stand-in with the same open / close event behaviour.
beforeAll(() => {
  const proto = HTMLDialogElement.prototype;
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    proto.close = function (this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  }
});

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
  const el = fixture.nativeElement as HTMLElement;
  const sheet = () => el.querySelector<HTMLDialogElement>('[data-testid="sources-sheet"]');
  const chips = () => [...el.querySelectorAll<HTMLButtonElement>('[data-testid="source-chip"]')];
  const openChip = async (i: number) => {
    chips()[i].click();
    await fixture.whenStable();
  };
  return { fixture, el, sheet, chips, openChip };
};

describe('AnswerView (claims, source chips, «Звідки це»)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('ends every claim with a source chip counting its sources', async () => {
    const { el, chips } = await render(fixtures.answer as AskResponse);
    const claims = el.querySelectorAll('[data-testid="claim"]');
    expect(claims).toHaveLength(2);
    expect(claims[0].textContent).toContain('Заглушка твердження c1.');
    expect(chips().map((c) => c.textContent?.trim())).toEqual(['джерело', '2 джерела']);
    expect(chips()[0].getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('opens one sheet with the sources of the tapped claim', async () => {
    const { sheet, openChip } = await render(fixtures.answer as AskResponse);
    expect(sheet()?.open).toBe(false);
    await openChip(1);
    expect(sheet()?.open).toBe(true);
    const rows = sheet()!.querySelectorAll('[data-testid="source"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Тестове відео 101');
    expect(rows[0].textContent).toContain('Коротко:');
    expect(rows[0].querySelector('a')?.textContent).toBe('Дивитися з 12:34');
    expect(rows[0].querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(rows[1].querySelector('a')?.textContent).toBe('Відкрити оригінал ↗');
  });

  it('shows a source without a summary: source line and link, no «Коротко:»', async () => {
    const { sheet, openChip } = await render(fixtures.variety_card as AskResponse);
    await openChip(3); // c4 cites source 103 (summary: null)
    const row = sheet()!.querySelector('[data-testid="source"]');
    expect(row?.textContent).toContain('Тестове відео 103');
    expect(row?.textContent).not.toContain('Коротко:');
    expect(row?.querySelector('[data-testid="source-link"]')).not.toBeNull();
  });

  it('closes on «Закрити» and returns focus to the chip', async () => {
    const { fixture, sheet, chips, openChip } = await render(fixtures.answer as AskResponse);
    await openChip(0);
    [...sheet()!.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === 'Закрити')
      ?.click();
    await fixture.whenStable();
    expect(sheet()?.open).toBe(false);
    expect(document.activeElement).toBe(chips()[0]);
  });

  it('closes on a backdrop click, not on a click inside the panel', async () => {
    const { fixture, sheet, openChip } = await render(fixtures.answer as AskResponse);
    await openChip(0);
    sheet()!.querySelector('h2')?.click();
    expect(sheet()?.open).toBe(true);
    sheet()!.click();
    await fixture.whenStable();
    expect(sheet()?.open).toBe(false);
  });

  it('renders claim and source text as text, never as HTML', async () => {
    const raw = structuredClone(fixtures.answer) as AskResponse;
    raw.claims[0].text = '<img src=x onerror=alert(1)> текст';
    raw.sources[0].summary = '<b>жирний</b>';
    const { el, sheet, openChip } = await render(raw);
    expect(el.querySelector('[data-testid="claim"] img')).toBeNull();
    await openChip(0);
    expect(sheet()!.querySelector('b')).toBeNull();
    expect(sheet()!.textContent).toContain('<b>жирний</b>');
  });

  it('shows no link for a non-https source url', async () => {
    const raw = structuredClone(fixtures.answer) as AskResponse;
    raw.sources[0].url = 'http://example.org/x';
    const { sheet, openChip } = await render(raw);
    await openChip(0);
    expect(sheet()!.querySelector('[data-testid="source-link"]')).toBeNull();
  });

  it('shows the qualifier of a conditional claim', async () => {
    const { el } = await render(fixtures.variety_card as AskResponse);
    expect(el.querySelectorAll('[data-testid="claim"]')[1].textContent).toContain(
      'Заглушка твердження c2, якщо умова-заглушка.',
    );
  });

  it('labels each sheet by its own title id (no duplicate ids with two answers)', async () => {
    const a = (await render(fixtures.answer as AskResponse)).sheet()!;
    const b = (await render(fixtures.answer as AskResponse)).sheet()!;
    const idA = a.getAttribute('aria-labelledby');
    expect(a.querySelector('h2')?.id).toBe(idA);
    expect(idA).not.toBe(b.getAttribute('aria-labelledby'));
  });

  it('renders each block through its registry component', async () => {
    const { el } = await render(fixtures.disputes as AskResponse);
    const views = [...el.querySelectorAll('[data-view]')].map((b) => b.getAttribute('data-view'));
    expect(views).toEqual(fixtures.disputes.blocks.map((b) => b.view));
  });

  // jsdom has no layout: this only guards the class that keeps a wide table from stretching a narrow page.
  it('lets every block shrink below its content width (min-w-0 on the grid item)', async () => {
    const { el } = await render(fixtures.comparison as AskResponse);
    expect(el.querySelector('gdb-block-host')?.classList).toContain('min-w-0');
    expect(el.querySelector('[role="region"]')?.classList).toContain('relative');
  });

  it('shows a timing answer like any answer (no «Коли» label)', async () => {
    const { el } = await render(fixtures.timing as AskResponse);
    const block = el.querySelector('[data-view="answer"]');
    expect(block?.getAttribute('data-emphasis')).toBe('timing');
    expect(block?.textContent).not.toContain('Коли');
    expect(block?.querySelectorAll('[data-testid="claim"]')).toHaveLength(1);
  });

  it('not_found: only the honest text, no chips and no search button', async () => {
    const { el } = await render(fixtures.not_found as AskResponse);
    const box = el.querySelector('[data-testid="not-found"]');
    expect(box?.textContent).toContain('На жаль, у нашій базі про це нічого немає');
    expect(box?.querySelector('[data-testid="source-chip"]')).toBeNull();
    expect(box?.querySelector('button, a')).toBeNull();
  });

  it('a block whose component fails to load shows a short notice, the others stay', async () => {
    const spy = vi.spyOn(blockRegistry.answer, 'load').mockRejectedValue(new Error('chunk'));
    try {
      const { el } = await render(fixtures.disputes as AskResponse);
      expect(el.querySelector('[data-testid="block-failed"]')?.textContent).toContain(
        'Не вдалося показати частину відповіді',
      );
      expect(el.querySelector('[data-view="disputes"]')).not.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('AnswerView clarifications', () => {
  it("shows the dispute's own caption instead of the default one", async () => {
    const base = fixtures.answer as AskResponse;
    const { el } = await render({
      ...base,
      clarifications: [
        {
          dispute_id: 2,
          status: 'conditional',
          caption: 'Змінювалося з часом:',
          text: 'Рядок',
          source_ids: [base.sources[0].id],
        },
      ],
    });
    const box = el.querySelector('[data-testid="clarification"]')!;
    expect(box.textContent).toContain('Змінювалося з часом:');
    expect(box.textContent).not.toContain('Залежить від умов:');
  });

  it('shows a settled dispute as clarified, with its sources, not as a conflict', async () => {
    const base = fixtures.answer as AskResponse;
    const id = base.sources[0].id;
    const { el, openChip, sheet, chips } = await render({
      ...base,
      clarifications: [
        { dispute_id: 1, status: 'resolved', text: 'Уточнене значення', source_ids: [id] },
      ],
    });
    const box = el.querySelector('[data-testid="clarification"]')!;
    expect(box.textContent).toContain('Уточнено автором:');
    expect(box.textContent).toContain('Уточнене значення');
    expect(el.textContent).not.toContain('Джерела кажуть різне');
    await openChip(chips().findIndex((c) => box.contains(c)));
    expect(sheet()?.hasAttribute('open')).toBe(true);
  });
});
