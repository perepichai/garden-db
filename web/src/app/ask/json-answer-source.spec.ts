import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { fixtures } from '@ui-catalog/fixtures';
import { firstValueFrom, toArray } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiConfig } from '../../../../supabase/functions/_shared/ai.config';
import { appConfig } from '../core/config';
import { supabaseInterceptor } from '../core/supabase.interceptor';
import { ANSWER_SOURCE, AnswerEvent } from './answer-source';
import { AskStore } from './ask-store';
import { ASK_URL, configuredAnswerSource, jsonAnswerSource } from './json-answer-source';

const interceptors = withInterceptors([supabaseInterceptor]);

describe('JsonAnswerSource', () => {
  let http: HttpTestingController;
  let client: HttpClient;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(interceptors), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    client = TestBed.inject(HttpClient);
  });
  afterEach(() => http.verify());

  const events = () => firstValueFrom(jsonAnswerSource(client).ask('калій').pipe(toArray()));

  it('posts only the question to `ask`, with the publishable key, and passes the reply on', async () => {
    const done = events();
    const req = http.expectOne(ASK_URL);
    expect(ASK_URL).toBe(`${appConfig.supabaseUrl}/functions/v1/ask`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ question: 'калій' });
    expect(req.request.headers.get('apikey')).toBe(appConfig.supabasePublishableKey);
    req.flush(fixtures.answer);
    expect(await done).toEqual([
      { type: 'progress', step: 'searching' },
      { type: 'result', response: fixtures.answer },
    ]);
  });

  it('turns every failed request into one error event and never retries', async () => {
    for (const status of [0, 400, 403, 404, 429, 503]) {
      const done = events();
      const req = http.expectOne(ASK_URL);
      if (status === 0) req.error(new ProgressEvent('error'));
      else req.flush({ error: 'x' }, { status, statusText: 'x' });
      expect((await done).slice(1)).toEqual([{ type: 'error' }]);
    }
  });

  it('«off» makes no request at all', async () => {
    const seen = await firstValueFrom(
      configuredAnswerSource('off', client).ask('калій').pipe(toArray()),
    );
    expect(seen).toEqual([{ type: 'error' }]);
    http.expectNone(ASK_URL);
  });

  it('the site is configured to ask the real function', () => {
    expect(appConfig.answerSource).toBe('ask');
  });
});

describe('JsonAnswerSource: time limits (real HTTP backend)', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      (_url: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
        ),
    );
    TestBed.configureTestingModule({ providers: [provideHttpClient(interceptors)] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for `ask` far longer than for other requests, then gives up', async () => {
    const seen: AnswerEvent['type'][] = [];
    jsonAnswerSource(TestBed.inject(HttpClient))
      .ask('калій')
      .subscribe((e) => seen.push(e.type));
    await vi.advanceTimersByTimeAsync(appConfig.askTimeoutMs - 1);
    expect(seen).toEqual(['progress']);
    await vi.advanceTimersByTimeAsync(2);
    expect(seen).toEqual(['progress', 'error']);
  });

  it('leaves a margin above the deadline of the server', () => {
    const server = aiConfig.ask.deadlineMs + aiConfig.ask.logTimeoutMs;
    expect(appConfig.askTimeoutMs).toBeGreaterThanOrEqual(server + 5000);
    expect(appConfig.requestTimeoutMs).toBeLessThan(aiConfig.ask.deadlineMs);
  });
});

// store → JsonAnswerSource → real HTTP backend. The server half of the path (handler → the same `parseAskResponse`) is in
// supabase/functions/ask/ask.test.ts: the server sources do not compile under this app's stricter TypeScript settings.
describe('JsonAnswerSource → AskStore (real HTTP backend)', () => {
  const reply = vi.fn<() => Response>();

  beforeEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    vi.stubGlobal('fetch', () => Promise.resolve(reply()));
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(interceptors),
        {
          provide: ANSWER_SOURCE,
          useFactory: (client: HttpClient) => jsonAnswerSource(client),
          deps: [HttpClient],
        },
        AskStore,
      ],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the validated answer and its quota', async () => {
    reply.mockReturnValue(new Response(JSON.stringify(fixtures.answer)));
    const store = TestBed.inject(AskStore);
    store.ask('калій');
    await vi.waitFor(() => expect(store.state()).toBe('done'));
    expect(store.response()).toEqual(fixtures.answer);
    expect(store.quota()).toEqual(fixtures.answer.quota);
  });

  it('a function that is not there ends as «не вдалося отримати відповідь»', async () => {
    reply.mockReturnValue(new Response('{"error":"x"}', { status: 404 }));
    const store = TestBed.inject(AskStore);
    store.ask('калій');
    await vi.waitFor(() => expect(store.state()).toBe('error'));
    expect(store.response()).toBeNull();
  });
});
