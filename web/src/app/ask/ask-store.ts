import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { catalogConfig } from '@ui-catalog/catalog.config';
import type { AskResponse, AskStatus, Quota } from '@ui-catalog/schemas';
import { parseAskResponse } from '@ui-catalog/validate';
import { Subscription } from 'rxjs';
import { ANSWER_SOURCE, AnswerEvent, ProgressStep } from './answer-source';

export type AskState = 'idle' | 'loading' | 'done' | 'limited' | 'error';

/**
 * The last question + answer (`response: null` after a transport failure: the question alone), kept for the tab's
 * lifetime so a reload restores it without a new (quota) request.
 */
export const STORAGE_KEY = 'gdb.ask.last.v1';
export const MAX_QUESTION_CHARS = catalogConfig.maxQuestionChars;

const stateOf = (s: AskStatus): AskState =>
  s === 'user_limit_reached' || s === 'global_limit_reached'
    ? 'limited'
    : s === 'ai_unavailable'
      ? 'error'
      : 'done';

/**
 * State of the AI page (signals): idle | loading | done | limited | error + the validated response + quota.
 * Provided by the page (not root), so zod and the catalog stay in the page's lazy chunk.
 */
@Injectable()
export class AskStore {
  private readonly source = inject(ANSWER_SOURCE);
  private sub: Subscription | undefined;

  readonly state = signal<AskState>('idle');
  readonly question = signal('');
  /** Grows with every question sent, so the same text asked again is still a new request (fallback search). */
  readonly attempt = signal(0);
  readonly response = signal<AskResponse | null>(null);
  /**
   * The latest quota state from the server; null until the first answer (no numbers are ever invented). After a
   * reload it is the quota saved with the last answer, so questions asked meanwhile in another tab are not counted
   * until the next answer brings a fresh value from the server.
   */
  readonly quota = signal<Quota | null>(null);
  /**
   * The transport's progress step. NOT shown in v1 (the page always says «Шукаю відповідь у джерелах…»); kept for the
   * later progress steps («шукаю в джерелах», «складаю відповідь», CLAUDE.md «Streaming») and Stage 7.
   */
  readonly step = signal<ProgressStep | null>(null);

  constructor() {
    this.restore();
    inject(DestroyRef).onDestroy(() => this.sub?.unsubscribe());
  }

  /** One question = one independent request. A new question cancels the view of a previous one. */
  ask(raw: string): void {
    const question = raw.trim();
    if (!question || question.length > MAX_QUESTION_CHARS || this.state() === 'loading') return;
    this.sub?.unsubscribe();
    this.question.set(question);
    this.attempt.update((n) => n + 1);
    this.response.set(null);
    this.step.set(null);
    this.state.set('loading');
    this.sub = this.source.ask(question).subscribe({
      next: (e) => this.onEvent(e),
      error: () => this.fail(),
      complete: () => {
        if (this.state() === 'loading') this.fail();
      },
    });
  }

  private onEvent(e: AnswerEvent): void {
    if (e.type === 'progress') {
      this.step.set(e.step);
    } else if (e.type === 'error') {
      this.fail();
    } else {
      // Re-validate with the SAME schemas as the server: invalid blocks are dropped, an unusable envelope fails.
      const r = parseAskResponse(e.response);
      if (!r) return this.fail();
      this.show(r);
      this.save(r);
    }
  }

  private show(r: AskResponse): void {
    this.response.set(r);
    this.quota.set(r.quota);
    this.step.set(null);
    this.state.set(stateOf(r.status));
  }

  private fail(): void {
    this.sub?.unsubscribe();
    this.step.set(null);
    this.state.set('error');
    this.save(null);
  }

  private save(r: AskResponse | null): void {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ question: this.question(), response: r }),
      );
    } catch {
      // storage is optional (private mode, quota, disabled)
    }
  }

  /** Restores the last answer of this tab. Anything invalid, or from a quota day that is over, is ignored. */
  private restore(): void {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved: unknown = JSON.parse(raw);
      if (typeof saved !== 'object' || saved === null) return;
      const { question, response } = saved as { question?: unknown; response?: unknown };
      if (typeof question !== 'string' || !question || question.length > MAX_QUESTION_CHARS) return;
      if (response === null) {
        this.question.set(question);
        this.state.set('error');
        return;
      }
      const r = parseAskResponse(response);
      if (!r || Date.parse(r.quota.resets_at) <= Date.now()) {
        sessionStorage.removeItem(STORAGE_KEY);
        return;
      }
      this.question.set(question);
      this.show(r);
    } catch {
      // unreadable storage: start clean
    }
  }
}
