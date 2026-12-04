import { Component, computed, inject, input } from '@angular/core';
import { AnswerContext } from './answer-context';
import { SourceChip } from './source-chip';

/**
 * One claim of the answer: its text (interpolation only, never HTML), the optional condition, and the source chip.
 * A claim id the answer does not hold renders nothing (the validator already dropped such references).
 */
@Component({
  selector: 'gdb-claim',
  imports: [SourceChip],
  template: `@if (claim(); as c) {
    {{ c.text }}
    @if (c.qualifier) {
      <span class="text-muted">({{ c.qualifier }}) </span>
    }
    @if (count() > 0) {
      <gdb-source-chip [count]="count()" (open)="ctx.showSources(c, $event)" />
    }
  }`,
})
export class ClaimView {
  readonly id = input.required<string>();

  protected readonly ctx = inject(AnswerContext);
  protected readonly claim = computed(() => this.ctx.claim(this.id()));
  protected readonly count = computed(() => {
    const c = this.claim();
    return c ? this.ctx.sourcesOf(c).length : 0;
  });
}
