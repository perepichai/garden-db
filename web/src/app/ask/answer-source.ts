import { InjectionToken } from '@angular/core';
import { Observable, of } from 'rxjs';

/** Steps the transport may report while an answer is prepared (no token streaming: unverified text is never shown). */
export type ProgressStep = 'searching' | 'composing';

/**
 * What a transport emits for one question. `result` carries the RAW response: the store re-validates it with the
 * shared catalog schemas (parseAskResponse) before anything is rendered. A transport may end without a result only
 * by emitting `error`.
 */
export type AnswerEvent =
  | { type: 'progress'; step: ProgressStep }
  | { type: 'result'; response: unknown }
  | { type: 'error' };

/**
 * The transport behind «Запитати» (CLAUDE.md «Agentic UI v1»): FixtureAnswerSource (development build), JsonAnswerSource
 * (PR 12, one POST to `ask`), later AgUiAnswerSource (Stage 7). Components never depend on a concrete transport.
 */
export interface AnswerSource {
  ask(question: string): Observable<AnswerEvent>;
}

export const ANSWER_SOURCE = new InjectionToken<AnswerSource>('AnswerSource');

/**
 * The PRODUCTION transport until JsonAnswerSource (PR 12): there is no AI backend yet, so every question ends as
 * «не вдалося отримати відповідь». Lives here, not in answer-source.provider.ts, because the development build (and
 * `ng test`) replaces that file, and this behaviour must stay testable.
 */
export const unavailableAnswerSource: AnswerSource = { ask: () => of({ type: 'error' }) };
