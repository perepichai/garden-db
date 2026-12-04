import { Component, computed, inject, linkedSignal } from '@angular/core';
import { FormField, form, maxLength, submit } from '@angular/forms/signals';
import { IconSparkle } from '../ui/icon-sparkle';
import { answerSourceProviders } from './answer-source.provider';
import {
  AI_UNAVAILABLE,
  GLOBAL_LIMIT,
  USER_LIMIT,
  limitFallback,
  quotaHint,
  resetTime,
} from './ask-copy';
import { AskStore, MAX_QUESTION_CHARS } from './ask-store';
import { AnswerView } from './answer-view';
import { FallbackSearch } from './fallback-search';

/**
 * The home page (`#/`): one question → one validated answer (CLAUDE.md «Agentic UI v1»). The question is never put in
 * the URL; the last answer survives a reload through sessionStorage (AskStore).
 */
@Component({
  selector: 'gdb-ask-page',
  imports: [FormField, IconSparkle, AnswerView, FallbackSearch],
  providers: [answerSourceProviders, AskStore],
  templateUrl: './ask-page.html',
})
export class AskPage {
  protected readonly store = inject(AskStore);

  protected readonly model = linkedSignal(() => ({ question: this.store.question() }));
  protected readonly askForm = form(this.model, (path) => {
    maxLength(path.question, MAX_QUESTION_CHARS, {
      message: `Не більше ${MAX_QUESTION_CHARS} символів`,
    });
  });

  protected readonly loading = computed(() => this.store.state() === 'loading');
  protected readonly unavailableText = AI_UNAVAILABLE;
  /** No AI answer is possible (limits, `ai_unavailable`, transport failure). `not_found` is an answer: no fallback. */
  protected readonly fallback = computed(() => {
    const s = this.store.state();
    return s === 'limited' || s === 'error';
  });
  /** Hidden while the limit message is shown: it would repeat the same text. */
  protected readonly hint = computed(() => {
    const q = this.store.quota();
    return q && this.store.state() !== 'limited' ? quotaHint(q) : null;
  });
  protected readonly limitText = computed(() => {
    const r = this.store.response();
    if (!r) return '';
    const time = resetTime(r.quota.resets_at);
    return limitFallback(
      r.status === 'global_limit_reached' ? GLOBAL_LIMIT(time) : USER_LIMIT(time),
    );
  });

  protected onSubmit(event: Event): void {
    event.preventDefault();
    void submit(this.askForm, async () => this.store.ask(this.model().question));
  }
}
