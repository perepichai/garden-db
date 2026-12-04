import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { fixtures } from '@ui-catalog/fixtures';
import { Observable, Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legacySearchRedirect, routes } from '../app.routes';
import { ANSWER_SOURCE, AnswerEvent } from './answer-source';
import { AskPage } from './ask-page';
import { AskStore, STORAGE_KEY } from './ask-store';

const result = (response: unknown): AnswerEvent => ({ type: 'result', response });

const open = async (ask: (q: string) => Observable<AnswerEvent>) => {
  const source = { ask: vi.fn(ask) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: '', component: AskPage },
        { path: 'search', component: Blank },
      ]),
    ],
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
  return { el, source, askQuestion, harness };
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
    expect(el.textContent).toContain('Не те, що шукали? Спробуйте запитати інакше.');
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
      /^Питання на сьогодні закінчились\. Нові будуть о \d\d:\d\d\.$/,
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
    expect(el.querySelector('[data-testid="unavailable"]')?.textContent).toContain(
      'Зараз не вдалося отримати відповідь.',
    );
  });

  it('explains not_found and opens the search with the same question', async () => {
    const { el, askQuestion, harness } = await open(() => of(result(fixtures.not_found)));
    await askQuestion('як вирощувати манго');
    const box = el.querySelector('[data-testid="not-found"]');
    expect(box?.textContent).toContain('На жаль, у нашій базі про це нічого немає');
    expect(box?.textContent).toContain('Ми не вигадуємо відповідей');
    expect(el.textContent).not.toContain('Не те, що шукали?');
    box?.querySelector('button')?.click();
    await harness.fixture.whenStable();
    expect(decodeURIComponent(TestBed.inject(Router).url)).toBe('/search?q=як вирощувати манго');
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
