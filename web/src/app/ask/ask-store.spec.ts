import { TestBed } from '@angular/core/testing';
import { fixtures } from '@ui-catalog/fixtures';
import { Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_SOURCE, AnswerEvent, unavailableAnswerSource } from './answer-source';
import { AskStore, STORAGE_KEY } from './ask-store';

const result = (response: unknown): AnswerEvent => ({ type: 'result', response });

const makeStore = (ask: (q: string) => Observable<AnswerEvent>) => {
  const source = { ask: vi.fn(ask) };
  TestBed.configureTestingModule({
    providers: [AskStore, { provide: ANSWER_SOURCE, useValue: source }],
  });
  return { store: TestBed.inject(AskStore), source };
};

describe('AskStore', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    // fixture quotas reset at 2026-12-05T00:00Z: pin «now» to the day before
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('starts idle with no quota numbers', () => {
    const { store } = makeStore(() => of());
    expect(store.state()).toBe('idle');
    expect(store.quota()).toBeNull();
  });

  it('shows a validated answer and its quota', () => {
    const { store, source } = makeStore(() => of(result(fixtures.answer)));
    store.ask('  калій  ');
    expect(source.ask).toHaveBeenCalledWith('калій');
    expect(store.state()).toBe('done');
    expect(store.response()?.claims).toHaveLength(2);
    expect(store.quota()?.user_remaining).toBe(17);
  });

  it('is loading until the result, and ignores a second question meanwhile', () => {
    const events = new Subject<AnswerEvent>();
    const { store, source } = makeStore(() => events);
    store.ask('a');
    events.next({ type: 'progress', step: 'searching' });
    expect(store.state()).toBe('loading');
    expect(store.step()).toBe('searching');
    store.ask('b');
    expect(source.ask).toHaveBeenCalledTimes(1);
    events.next(result(fixtures.answer));
    expect(store.state()).toBe('done');
    expect(store.step()).toBeNull();
  });

  it('maps the limit statuses to «limited» and ai_unavailable to «error»', () => {
    const { store } = makeStore((q) => of(result(fixtures[q as keyof typeof fixtures])));
    store.ask('user_limit_reached');
    expect(store.state()).toBe('limited');
    store.ask('global_limit_reached');
    expect(store.state()).toBe('limited');
    store.ask('ai_unavailable');
    expect(store.state()).toBe('error');
    store.ask('not_found');
    expect(store.state()).toBe('done');
  });

  it('fails on an unusable response, a transport error, or a stream without a result', () => {
    for (const ask of [
      () => of(result({ status: 'ok' })),
      () => of<AnswerEvent>({ type: 'error' }),
      () => throwError(() => new Error('network')),
      () => of<AnswerEvent>({ type: 'progress', step: 'searching' }),
    ]) {
      TestBed.resetTestingModule();
      const { store } = makeStore(ask);
      store.ask('x');
      expect(store.state()).toBe('error');
      expect(store.response()).toBeNull();
    }
  });

  it('drops invalid blocks through the shared validator before showing anything', () => {
    const raw = {
      ...fixtures.disputes,
      blocks: [...fixtures.disputes.blocks, { view: 'answer', props: { claim_ids: [] } }],
    };
    const { store } = makeStore(() => of(result(raw)));
    store.ask('x');
    expect(store.response()?.blocks).toEqual(fixtures.disputes.blocks);
  });

  it('ignores empty and over-long questions', () => {
    const { store, source } = makeStore(() => of(result(fixtures.answer)));
    store.ask('   ');
    store.ask('я'.repeat(501));
    expect(source.ask).not.toHaveBeenCalled();
  });

  it('restores the last answer of the tab without a new request', () => {
    const first = makeStore(() => of(result(fixtures.timing)));
    first.store.ask('коли кербовка');
    TestBed.resetTestingModule();
    const { store, source } = makeStore(() => of());
    expect(source.ask).not.toHaveBeenCalled();
    expect(store.state()).toBe('done');
    expect(store.question()).toBe('коли кербовка');
    expect(store.response()).toEqual(fixtures.timing);
  });

  it('does not restore an answer from a quota day that is over, or broken storage', () => {
    makeStore(() => of(result(fixtures.answer))).store.ask('x');
    vi.setSystemTime(new Date('2026-12-05T00:00:01Z'));
    TestBed.resetTestingModule();
    expect(makeStore(() => of()).store.state()).toBe('idle');
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();

    sessionStorage.setItem(STORAGE_KEY, '{not json');
    TestBed.resetTestingModule();
    expect(makeStore(() => of()).store.state()).toBe('idle');

    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ question: 'x', response: { status: 'ok' } }),
    );
    TestBed.resetTestingModule();
    expect(makeStore(() => of()).store.state()).toBe('idle');
  });

  it('production transport: no AI backend yet → error, nothing invented', () => {
    TestBed.configureTestingModule({
      providers: [AskStore, { provide: ANSWER_SOURCE, useValue: unavailableAnswerSource }],
    });
    const store = TestBed.inject(AskStore);
    store.ask('калій');
    expect(store.state()).toBe('error');
    expect(store.quota()).toBeNull();
  });
});
