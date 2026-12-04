import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Observable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../core/api';
import { DbUnavailableError, RateLimitedError } from '../core/errors';
import { FacetRow, SearchResponse, SearchRow } from '../core/search.model';
import { SearchPage } from './search-page';

const hit: SearchRow = {
  id: 382,
  source_id: 's',
  source_name: 'Питомник',
  doc_type: 'answer',
  url: 'https://www.youtube.com/watch?v=abc',
  media_youtube_id: 'abc',
  media_title: 'Формування саду',
  timestamp_start: null,
  timestamp_end: null,
  doc_date: '2026-03-01',
  date_approx: true,
  crops: ['sweet_cherry'],
  categories: [],
  varieties: ['Staccato'],
  rootstocks: [],
  low_info: false,
  snippet: 'Кербовку на ПЕРСИКЕ <b>x</b> делать нельзя',
  snippet_kind: 'summary',
};
const facet: FacetRow = { facet: 'crop', value: 'peach', label: 'Персик', n: 3 };

const reply = (over: Partial<SearchResponse> = {}): SearchResponse => ({
  rows: [hit],
  facets: [facet],
  vectors: 'fresh',
  degraded: false,
  ...over,
});

const fakeApi = (over: Partial<Record<'search' | 'crops', () => Observable<unknown>>> = {}) => ({
  search: vi.fn(over.search ?? (() => of(reply()))),
  crops: vi.fn(over.crops ?? (() => of([{ slug: 'peach', label_uk: 'Персик' }]))),
});

const open = async (url: string, api: ReturnType<typeof fakeApi>) => {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '', component: SearchPage }]),
      { provide: Api, useValue: api },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url, SearchPage);
  await harness.fixture.whenStable();
  return harness;
};

describe('SearchPage', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('shows examples and crop chips without a query, and does not search', async () => {
    const api = fakeApi();
    const h = await open('/', api);
    const text = (h.routeNativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('З чого почати');
    expect(text).toContain('Персик');
    expect(api.search).not.toHaveBeenCalled();
  });

  it('renders result cards with highlight, label and original link, without a takedown link', async () => {
    const api = fakeApi();
    const h = await open('/?q=кербовка', api);
    const el = h.routeNativeElement as HTMLElement;
    expect(api.search).toHaveBeenCalledWith({ q: 'кербовка', filters: {} }, 20);
    expect(el.querySelectorAll('[data-testid="card"]')).toHaveLength(1);
    expect(el.querySelector('[data-testid="snippet"] span')?.textContent).toContain('коротко');
    expect(el.querySelector('mark')?.textContent).toBe('ПЕРСИКЕ');
    expect(el.querySelector<HTMLAnchorElement>('[data-testid="original-link"]')?.href).toBe(
      'https://www.youtube.com/watch?v=abc',
    );
    expect(el.querySelector('[data-testid="report-link"]')).toBeNull();
    expect(el.textContent).not.toContain('Повідомити про проблему');
  });

  it('renders markup in a snippet as text, never as HTML', async () => {
    const h = await open('/?q=x', fakeApi());
    const el = h.routeNativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="snippet"] b')).toBeNull();
    expect(el.querySelector('[data-testid="snippet"]')?.textContent).toContain('<b>x</b>');
  });

  it('passes URL filters to the API and marks active facets', async () => {
    const api = fakeApi();
    const h = await open('/?q=x&crop=peach', api);
    expect(api.search).toHaveBeenCalledWith({ q: 'x', filters: { crop: ['peach'] } }, 20);
    const box = (h.routeNativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-testid="facets"] input[type=checkbox]',
    );
    expect(box?.checked).toBe(true);
    const layout = (h.routeNativeElement as HTMLElement).querySelector(
      '[data-testid="results-layout"]',
    );
    // two columns come from md:has-[>aside]: the facets must be a direct child of the layout
    expect(layout?.querySelector(':scope > aside')).not.toBeNull();
  });

  it('shows the friendly message when the database is unavailable', async () => {
    const api = fakeApi({ search: () => throwError(() => new DbUnavailableError()) });
    const h = await open('/?q=x', api);
    expect((h.routeNativeElement as HTMLElement).textContent).toContain(
      'База тимчасово недоступна, спробуйте пізніше',
    );
  });

  it('shows a note when the query vector was not used (budget spent)', async () => {
    const h = await open(
      '/?q=x',
      fakeApi({ search: () => of(reply({ vectors: 'none', degraded: true })) }),
    );
    const el = h.routeNativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="degraded-note"]')?.textContent).toContain(
      'Смисловий пошук тимчасово недоступний',
    );
    expect(el.querySelectorAll('[data-testid="card"]')).toHaveLength(1);
  });

  it('does not show that note for a normal answer', async () => {
    const h = await open('/?q=x', fakeApi());
    expect(
      (h.routeNativeElement as HTMLElement).querySelector('[data-testid="degraded-note"]'),
    ).toBeNull();
  });

  it('tells the user to wait when the gate rate-limits (429)', async () => {
    const h = await open(
      '/?q=x',
      fakeApi({ search: () => throwError(() => new RateLimitedError()) }),
    );
    const el = h.routeNativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="rate-limited"]')?.textContent).toContain(
      'Забагато запитів',
    );
    expect(el.textContent).not.toContain('База тимчасово недоступна');
    expect(el.querySelector('[data-testid="facets"]')).toBeNull();
    const layout = el.querySelector('[data-testid="results-layout"]');
    expect(layout?.querySelector(':scope > aside')).toBeNull();
  });

  it('retries the search from the error message', async () => {
    let calls = 0;
    const api = fakeApi({
      search: () => (++calls === 1 ? throwError(() => new DbUnavailableError()) : of(reply())),
    });
    const h = await open('/?q=x', api);
    const el = h.routeNativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="unavailable"] button')?.click();
    await h.fixture.whenStable();
    expect(api.search).toHaveBeenCalledTimes(2);
    expect(el.querySelectorAll('[data-testid="card"]')).toHaveLength(1);
  });

  it('shows the database message without a query when the crop list fails', async () => {
    const h = await open('/', fakeApi({ crops: () => throwError(() => new DbUnavailableError()) }));
    expect((h.routeNativeElement as HTMLElement).textContent).toContain(
      'База тимчасово недоступна, спробуйте пізніше',
    );
  });

  it('shows an empty-result message', async () => {
    const h = await open('/?q=zzz', fakeApi({ search: () => of(reply({ rows: [], facets: [] })) }));
    expect((h.routeNativeElement as HTMLElement).textContent).toContain(
      'Нічого не знайдено. Спробуйте інші слова або зніміть фільтри.',
    );
  });
});
