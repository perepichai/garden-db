import { Component, computed, inject, input } from '@angular/core';
import { AnswerContext } from './answer-context';
import { conditionalText } from './ask-copy';
import { SourceChip } from './source-chip';

/**
 * One claim of the answer: its text (interpolation only, never HTML), the optional condition, and the source chip.
 * With `conditional` (an attribute / cell / item whose status is conditional) the condition is part of the sentence:
 * «[значення], якщо [умова]»; otherwise it follows in brackets.
 * A claim id the answer does not hold renders nothing (the validator already dropped such references).
 */
@Component({
  selector: 'gdb-claim',
  imports: [SourceChip],
  template: `@if (claim(); as c) {
    @if (sentence(); as sentence) {
      {{ sentence }}
    } @else {
      {{ c.text }}
      @if (c.qualifier) {
        <span class="text-muted">({{ c.qualifier }}) </span>
      }
    }
    @if (count() > 0) {
      <gdb-source-chip [count]="count()" (open)="ctx.showSources(c, $event)" />
    }
  }`,
})
export class ClaimView {
  readonly id = input.required<string>();
  readonly conditional = input(false);

  protected readonly ctx = inject(AnswerContext);
  protected readonly claim = computed(() => this.ctx.claim(this.id()));
  /** «…, якщо [умова]» for a conditional value with a qualifier, else null. */
  protected readonly sentence = computed(() => {
    const c = this.claim();
    return this.conditional() && c?.qualifier ? conditionalText(c.text, c.qualifier) : null;
  });
  protected readonly count = computed(() => {
    const c = this.claim();
    return c ? this.ctx.sourcesOf(c).length : 0;
  });
}
