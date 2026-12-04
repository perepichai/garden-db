import { Component, computed, inject, linkedSignal } from '@angular/core';
import { FormField, form, maxLength, submit } from '@angular/forms/signals';
import { Router } from '@angular/router';
import { IconSparkle } from '../ui/icon-sparkle';
import { answerSourceProviders } from './answer-source.provider';
import { GLOBAL_LIMIT, USER_LIMIT, quotaHint, resetTime } from './ask-copy';
import { AskStore, MAX_QUESTION_CHARS } from './ask-store';
import { AnswerView } from './answer-view';

/**
 * The home page (`#/`): one question → one validated answer (CLAUDE.md «Agentic UI v1»). The question is never put in
 * the URL; the last answer survives a reload through sessionStorage (AskStore).
 */
@Component({
  selector: 'gdb-ask-page',
  imports: [FormField, IconSparkle, AnswerView],
  providers: [answerSourceProviders, AskStore],
  templateUrl: './ask-page.html',
})
export class AskPage {
  protected readonly store = inject(AskStore);
  private readonly router = inject(Router);

  protected readonly model = linkedSignal(() => ({ question: this.store.question() }));
  protected readonly askForm = form(this.model, (path) => {
    maxLength(path.question, MAX_QUESTION_CHARS, {
      message: `Не більше ${MAX_QUESTION_CHARS} символів`,
    });
  });

  protected readonly loading = computed(() => this.store.state() === 'loading');
  /** Hidden while the limit message is shown: it would repeat the same text. */
  protected readonly hint = computed(() => {
    const q = this.store.quota();
    return q && this.store.state() !== 'limited' ? quotaHint(q) : null;
  });
  protected readonly limitText = computed(() => {
    const r = this.store.response();
    if (!r) return '';
    const time = resetTime(r.quota.resets_at);
    return r.status === 'global_limit_reached' ? GLOBAL_LIMIT(time) : USER_LIMIT(time);
  });
  protected readonly notFound = computed(
    () => this.store.response()?.blocks.some((b) => b.view === 'not_found') ?? false,
  );

  /**
   * «Пошукати схожі матеріали». TEMPORARY until the inline fallback (PR 8): this puts the question into the URL and the
   * browser history; the fallback must keep it out of the URL (CLAUDE.md: the question is NOT put in the URL).
   */
  protected searchSimilar(): void {
    void this.router.navigate(['/search'], { queryParams: { q: this.store.question() } });
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    void submit(this.askForm, async () => this.store.ask(this.model().question));
  }
}
