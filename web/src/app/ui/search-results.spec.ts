import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { DbUnavailableError, RateLimitedError } from '../core/errors';
import { SearchResponse, SearchRow } from '../core/search.model';
import { SearchResults } from './search-results';

// The list on its own, as the AI page will use it for the fallback search (no facets, no URL state).
const row = (id: number, over: Partial<SearchRow> = {}): SearchRow => ({
  id,
  source_id: 's',
  source_name: 'Джерело',
  doc_type: 'transcript',
  url: `https://www.youtube.com/watch?v=v${id}&t=5s`,
  media_youtube_id: `v${id}`,
  media_title: 'Відео',
  timestamp_start: 5,
  timestamp_end: 9,
  doc_date: null,
  date_approx: false,
  crops: [],
  categories: [],
  varieties: [],
  rootstocks: [],
  low_info: false,
  snippet: 'Підсумок',
  snippet_kind: 'summary',
  ...over,
});

const reply = (rows: SearchRow[], degraded = false): SearchResponse => ({
  rows,
  facets: [],
  vectors: degraded ? 'none' : 'fresh',
  degraded,
});

const render = async (
  inputs: Record<string, unknown>,
): Promise<ComponentFixture<SearchResults>> => {
  const f = TestBed.createComponent(SearchResults);
  for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
  await f.whenStable();
  return f;
};

const el = (f: ComponentFixture<SearchResults>): HTMLElement => f.nativeElement;

describe('SearchResults', () => {
  it('renders cards with the summary label and the original link only', async () => {
    const f = await render({ response: reply([row(1)]) });
    expect(el(f).querySelectorAll('[data-testid="card"]')).toHaveLength(1);
    expect(el(f).querySelector('[data-testid="snippet"]')?.textContent).toContain('коротко');
    expect(el(f).querySelectorAll('footer a')).toHaveLength(1);
    expect(el(f).querySelector('[data-testid="original-link"]')).not.toBeNull();
  });

  it('shows no «коротко» line for an empty summary, and no footer without a safe link', async () => {
    const f = await render({ response: reply([row(1, { snippet: '', url: 'http://x.org' })]) });
    expect(el(f).querySelector('[data-testid="card"]')).not.toBeNull();
    expect(el(f).querySelector('[data-testid="snippet"]')).toBeNull();
    expect(el(f).querySelector('footer')).toBeNull();
  });

  it('uses source-neutral copy: «Відкрити оригінал», no source name', async () => {
    const f = await render({ response: reply([row(1)]) });
    expect(el(f).querySelector('[data-testid="original-link"]')?.textContent).toContain(
      'Відкрити оригінал',
    );
    expect(el(f).textContent).not.toContain('YouTube');
  });

  it('suggests removing filters only when the caller shows them', async () => {
    const plain = await render({ response: reply([]) });
    expect(el(plain).textContent).toContain('Нічого не знайдено. Спробуйте інші слова.');
    expect(el(plain).textContent).not.toContain('фільтри');
    const filtered = await render({ response: reply([]), withFilters: true });
    expect(el(filtered).textContent).toContain('або зніміть фільтри');
  });

  it('shows the loading text before the first reply', async () => {
    const f = await render({ loading: true });
    expect(el(f).textContent).toContain('Шукаю в базі');
    expect(el(f).querySelector('section')?.getAttribute('aria-busy')).toBe('true');
  });

  it('shows the degraded note together with the results', async () => {
    const f = await render({ response: reply([row(1)], true) });
    expect(el(f).querySelector('[data-testid="degraded-note"]')).not.toBeNull();
    expect(el(f).querySelectorAll('[data-testid="card"]')).toHaveLength(1);
  });

  it('maps 429 to «Забагато запитів» and anything else to «База недоступна», both with retry', async () => {
    const limited = await render({ error: new RateLimitedError() });
    expect(el(limited).querySelector('[data-testid="rate-limited"]')).not.toBeNull();
    expect(el(limited).querySelector('[data-testid="unavailable"]')).toBeNull();

    const down = await render({ error: new DbUnavailableError() });
    let retried = 0;
    down.componentInstance.retry.subscribe(() => retried++);
    el(down).querySelector<HTMLButtonElement>('[data-testid="unavailable"] button')?.click();
    expect(retried).toBe(1);
  });

  it('offers «Показати більше» only for a full page below the cap', async () => {
    const page = Array.from({ length: 20 }, (_, i) => row(i + 1));
    const full = await render({ response: reply(page), limit: 20 });
    let more = 0;
    full.componentInstance.loadMore.subscribe(() => more++);
    const button = [...el(full).querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Показати більше'),
    );
    button?.click();
    expect(more).toBe(1);
    expect(el(full).textContent).toContain('Знайдено: 20+');

    const short = await render({ response: reply(page.slice(0, 7)), limit: 20 });
    expect(el(short).textContent).not.toContain('Показати більше');
  });

  it('hides «Показати більше» at the cap even for a full page (maxPageSize)', async () => {
    const page = Array.from({ length: 50 }, (_, i) => row(i + 1));
    const capped = await render({ response: reply(page), limit: 50 });
    expect(el(capped).querySelectorAll('[data-testid="card"]')).toHaveLength(50);
    expect(el(capped).textContent).not.toContain('Показати більше');
    expect(el(capped).textContent).toContain('Знайдено: 50');
    expect(el(capped).textContent).not.toContain('Знайдено: 50+');
  });
});
