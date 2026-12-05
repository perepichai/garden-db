import { HttpClient, HttpContext } from '@angular/common/http';
import { catchError, map, of, startWith } from 'rxjs';
import { AnswerSourceKind, appConfig } from '../core/config';
import { REQUEST_TIMEOUT_MS } from '../core/supabase.interceptor';
import { AnswerEvent, AnswerSource, unavailableAnswerSource } from './answer-source';

export const ASK_URL = `${appConfig.supabaseUrl}/functions/v1/ask`;

/**
 * JsonAnswerSource: one POST to the Edge Function `ask` per question, never retried (every request that reaches the
 * server is counted against the daily quota). Any failure (offline, timeout, non-2xx) is the one `error` event; the
 * body of a 2xx reply goes to the store unchecked, which validates it with the shared schemas.
 */
export const jsonAnswerSource = (http: HttpClient): AnswerSource => ({
  ask: (question) =>
    http
      .post<unknown>(
        ASK_URL,
        { question },
        { context: new HttpContext().set(REQUEST_TIMEOUT_MS, appConfig.askTimeoutMs) },
      )
      .pipe(
        map((response): AnswerEvent => ({ type: 'result', response })),
        catchError(() => of<AnswerEvent>({ type: 'error' })),
        startWith<AnswerEvent>({ type: 'progress', step: 'searching' }),
      ),
});

/** The transport the configuration asks for. */
export const configuredAnswerSource = (kind: AnswerSourceKind, http: HttpClient): AnswerSource =>
  kind === 'ask' ? jsonAnswerSource(http) : unavailableAnswerSource;
