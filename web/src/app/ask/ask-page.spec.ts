import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { fixtures } from '@ui-catalog/fixtures';
import { Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legacySearchRedirect, routes } from '../app.routes';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { DbUnavailableError, RateLimitedError } from '../core/errors';
import { SearchResponse, SearchRow, SearchState } from '../core/search.model';
import { ANSWER_SOURCE, AnswerEvent } from './answer-source';
import { AskPage } from './ask-page';
import { AskStore, STORAGE_KEY } from './ask-store';

const result = (response: unknown): AnswerEvent => ({ type: 'result', response });

const row = (id: number): SearchRow => ({
  id,
  source_id: 's',
  source_name: 'Джерело',
  doc_type: 'answer',
  url: `https://example.org/${id}`,
  media_youtube_id: null,
  media_title: null,
  timestamp_start: null,
  timestamp_end: null,
  doc_date: null,
  date_approx: false,
  crops: [],
  categories: [],
  varieties: [],
  rootstocks: [],
  low_info: false,
  snippet: 'Підсумок',
  snippet_kind: 'summary',
});

const found = (n = 1, degraded = false): SearchResponse => ({
  rows: Array.from({ length: n }, (_, i) => row(i + 1)),
  facets: [],
  vectors: degraded ? 'none' : 'fresh',
  degraded,
});

type Search = (state: SearchState, limit: number) => Observable<SearchResponse>;

const open = async (
  ask: (q: string) => Observable<AnswerEvent>,
  search: Search = () => of(found()),
) => {
  const api = { search: vi.fn(search) };
  const source = { ask: vi.fn(ask) };
  TestBed.configureTestingModule({
    providers: [provideRouter([{ path: '', component: AskPage }]), { provide: Api, useValue: api }],
  });
  // the page provides its own transport; tests swap it for a fake
  TestBed.overrideComponent(AskPage, {
    set: { providers: [AskStore, { provide: ANSWER_SOURCE, useValue: source }] },
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl('/', AskPage);
  await harness.fixture.whenStable();
  const el = harness.routeNativeElement as HTMLElement;
  const askQuestion = async (text: string) => {
    const input = el.querySelector<HTMLInputElement>('#question');
    if (!input) throw new Error('no input');
    input.value = text;
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLFormElement>('[data-testid="ask-form"]')?.requestSubmit();
    await harness.fixture.whenStable();
  };
  return { el, source, api, askQuestion, harness };
};

describe('AskPage', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('is the home route; the search moved to #/search', async () => {
    const home = routes.find((r) => r.path === '');
    const search = routes.find((r) => r.path === 'search');
    expect(await home?.loadComponent?.()).toBe(AskPage);
    expect(search?.loadComponent).toBeDefined();
  });

  it('shows the field and the «Запитати» button, and no quota numbers before an answer', async () => {
    const { el } = await open(() => of());
    expect(el.querySelector<HTMLInputElement>('#question')?.placeholder).toBe(
      'Напишіть питання своїми словами',
    );
    expect(el.querySelector('button[type=submit]')?.textContent).toContain('Запитати');
    expect(el.querySelector('[data-testid="icon-sparkle"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="quota-hint"]')).toBeNull();
  });

  it('asks, shows the loading text, then the answer and the quota hint', async () => {
    const events = new Subject<AnswerEvent>();
    const { el, source, askQuestion, harness } = await open(() => events);
    await askQuestion('калій');
    expect(source.ask).toHaveBeenCalledWith('калій');
    expect(el.textContent).toContain('Шукаю відповідь у джерелах…');
    expect(el.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true);

    events.next(result(fixtures.answer));
    await harness.fixture.whenStable();
    const blocks = el.querySelectorAll('[data-testid="block"]');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].textContent).toContain('Заглушка твердження c1.');
    expect(el.querySelector('[data-testid="quota-hint"]')?.textContent).toContain(
      'Сьогодні ще 17 питань',
    );
    expect(el.textContent).not.toContain('Не те, що шукали?');
  });

  it('renders model text as text, never as HTML', async () => {
    const raw = structuredClone(fixtures.answer);
    raw.claims[0].text = '<img src=x onerror=alert(1)> текст';
    const { el, askQuestion } = await open(() => of(result(raw)));
    await askQuestion('x');
    expect(el.querySelector('[data-testid="block"] img')).toBeNull();
    expect(el.querySelector('[data-testid="block"]')?.textContent).toContain('<img');
  });

  it('shows the limit message with the reset time and no answer', async () => {
    const { el, askQuestion } = await open(() => of(result(fixtures.user_limit_reached)));
    await askQuestion('x');
    expect(el.querySelector('[data-testid="limited"]')?.textContent).toMatch(
      /^\s*Питання на сьогодні закінчились\. Нові будуть о \d\d:\d\d\. А поки ось матеріали за вашим запитом\.\s*$/,
    );
    expect(el.querySelector('[data-testid="block"]')).toBeNull();
  });

  it('shows the limit text once: the quota hint hides while the limit message is shown', async () => {
    const { el, askQuestion } = await open(() => of(result(fixtures.user_limit_reached)));
    await askQuestion('x');
    const text = el.textContent ?? '';
    expect(text.split('Питання на сьогодні закінчились').length - 1).toBe(1);
    expect(el.querySelector('[data-testid="quota-hint"]')).toBeNull();
  });

  it('shows the global limit message', async () => {
    const { el, askQuestion } = await open(() => of(result(fixtures.global_limit_reached)));
    await askQuestion('x');
    expect(el.querySelector('[data-testid="limited"]')?.textContent).toContain(
      'Сьогодні AI-відповіді закінчились для всіх',
    );
  });

  it('shows the unavailable message when no answer can be produced', async () => {
    const { el, askQuestion } = await open(() => of<AnswerEvent>({ type: 'error' }));
    await askQuestion('x');
    expect(el.querySelector('[data-testid="ai-unavailable"]')?.textContent?.trim()).toBe(
      'Зараз не вдалося отримати відповідь. Ось матеріали за вашим запитом.',
    );
  });

  it.each([
    ['user limit', result(fixtures.user_limit_reached)],
    ['global limit', result(fixtures.global_limit_reached)],
    ['ai_unavailable', result(fixtures.ai_unavailable)],
    ['transport error', { type: 'error' } as AnswerEvent],
  ])('falls back to the search with the same question: %s', async (_, event) => {
    const { el, api, askQuestion } = await open(() => of(event));
    await askQuestion('  калій  ');
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.search).toHaveBeenCalledWith({ q: 'калій', filters: {} }, appConfig.pageSize);
    expect(el.querySelectorAll('[data-testid="card"]')).toHaveLength(1);
    expect(el.querySelector('[data-testid="facets"]')).toBeNull();
  });

  it.each([
    ['an answer', fixtures.answer],
    ['not_found', fixtures.not_found],
  ])('does not search for %s', async (_, response) => {
    const { el, api, askQuestion } = await open(() => of(result(response)));
    await askQuestion('x');
    expect(api.search).not.toHaveBeenCalled();
    expect(el.querySelector('gdb-fallback-search')).toBeNull();
  });

  it('keeps the search behaviour in the fallback: degraded note, 429, database unavailable', async () => {
    const down = () => of<AnswerEvent>({ type: 'error' });
    const degraded = await open(down, () => of(found(1, true)));
    await degraded.askQuestion('x');
    expect(degraded.el.querySelector('[data-testid="degraded-note"]')).not.toBeNull();

    TestBed.resetTestingModule();
    sessionStorage.clear();
    const limited = await open(down, () => throwError(() => new RateLimitedError()));
    await limited.askQuestion('x');
    expect(limited.el.querySelector('[data-testid="rate-limited"]')?.textContent).toContain(
      'Забагато запитів',
    );

    TestBed.resetTestingModule();
    sessionStorage.clear();
    const broken = await open(down, () => throwError(() => new DbUnavailableError()));
    await broken.askQuestion('x');
    expect(broken.el.querySelector('[data-testid="unavailable"]')?.textContent).toContain(
      'База тимчасово недоступна',
    );
    broken.el.querySelector<HTMLButtonElement>('[data-testid="unavailable"] button')?.click();
    await broken.harness.fixture.whenStable();
    expect(broken.api.search).toHaveBeenCalledTimes(2);
  });

  it('loads more results, and starts from the first page for a new question', async () => {
    const { el, api, askQuestion, harness } = await open(
      () => of<AnswerEvent>({ type: 'error' }),
      (_, limit) => of(found(limit)),
    );
    await askQuestion('перше');
    [...el.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Показати більше'))
      ?.click();
    await harness.fixture.whenStable();
    expect(api.search).toHaveBeenLastCalledWith({ q: 'перше', filters: {} }, appConfig.maxPageSize);

    await askQuestion('друге');
    expect(api.search).toHaveBeenLastCalledWith({ q: 'друге', filters: {} }, appConfig.pageSize);
    expect(api.search).toHaveBeenCalledTimes(3);
  });

  it('searches again when the same question is sent again to a synchronous transport', async () => {
    let calls = 0;
    const { el, api, askQuestion } = await open(
      () => of<AnswerEvent>({ type: 'error' }),
      () => (++calls === 1 ? throwError(() => new DbUnavailableError()) : of(found())),
    );
    await askQuestion('калій');
    await askQuestion('калій');
    expect(api.search).toHaveBeenCalledTimes(2);
    expect(el.querySelectorAll('[data-testid="card"]')).toHaveLength(1);
  });

  it.each([
    ['a limit answer', { question: 'калій', response: fixtures.user_limit_reached }, 'limited'],
    ['a transport failure', { question: 'калій', response: null }, 'ai-unavailable'],
  ])('restores %s after a reload: one search, no AI request', async (_, saved, notice) => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    const { el, source, api } = await open(() => of());
    expect(source.ask).not.toHaveBeenCalled();
    expect(el.querySelector<HTMLInputElement>('#question')?.value).toBe('калій');
    expect(el.querySelector(`[data-testid="${notice}"]`)).not.toBeNull();
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.search).toHaveBeenCalledWith({ q: 'калій', filters: {} }, appConfig.pageSize);
  });

  it('keeps the question of a transport failure for a reload', async () => {
    const { askQuestion } = await open(() => of<AnswerEvent>({ type: 'error' }));
    await askQuestion('калій');
    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null')).toEqual({
      question: 'калій',
      response: null,
    });
  });

  it('removes the fallback while the next question is loading', async () => {
    const answers = [new Subject<AnswerEvent>(), new Subject<AnswerEvent>()];
    let n = 0;
    const { el, askQuestion, harness } = await open(() => answers[n++]);
    await askQuestion('перше');
    answers[0].next(result(fixtures.ai_unavailable));
    await harness.fixture.whenStable();
    expect(el.querySelector('gdb-fallback-search')).not.toBeNull();

    await askQuestion('друге');
    expect(el.querySelector('gdb-fallback-search')).toBeNull();
  });

  it('explains not_found, with no search button and no «Не те» line', async () => {
    const { el, askQuestion } = await open(() => of(result(fixtures.not_found)));
    await askQuestion('як вирощувати манго');
    const box = el.querySelector('[data-testid="not-found"]');
    expect(box?.textContent).toContain('На жаль, у нашій базі про це нічого немає');
    expect(box?.textContent).toContain('Ми не вигадуємо відповідей');
    expect(el.textContent).not.toContain('Не те, що шукали?');
    expect(box?.querySelector('button, a')).toBeNull();
  });

  it('restores the last answer after a reload without a new request', async () => {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ question: 'коли кербовка', response: fixtures.timing }),
    );
    const { el, source } = await open(() => of());
    expect(source.ask).not.toHaveBeenCalled();
    expect(el.querySelector<HTMLInputElement>('#question')?.value).toBe('коли кербовка');
    expect(el.querySelectorAll('[data-testid="block"]')).toHaveLength(1);
  });

  it('rejects an over-long question with a message and no request', async () => {
    const { el, source, askQuestion } = await open(() => of());
    await askQuestion('я'.repeat(501));
    expect(source.ask).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Не більше 500 символів');
  });
});

@Component({ template: '' })
class Blank {}

describe('legacy search links', () => {
  beforeEach(() => TestBed.resetTestingModule());

  const go = async (url: string) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', pathMatch: 'full', canActivate: [legacySearchRedirect], component: Blank },
          { path: 'search', component: Blank },
        ]),
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return TestBed.inject(Router).url;
  };

  it('sends #/?q=… to #/search with all parameters', async () => {
    expect(decodeURIComponent(await go('/?q=калій&crop=peach'))).toBe('/search?q=калій&crop=peach');
  });

  it('keeps #/ without q on the AI page', async () => {
    expect(await go('/')).toBe('/');
  });
});
