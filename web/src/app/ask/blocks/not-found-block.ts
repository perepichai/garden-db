import { Component, inject, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { AnswerContext } from '../answer-context';

/** `not_found` (always the only block): an honest «nothing in the base» + «Пошукати схожі матеріали». */
@Component({
  selector: 'gdb-not-found-block',
  template: `<article
    class="block-card"
    data-testid="not-found"
    data-view="not_found"
    [attr.data-reason]="props().reason"
  >
    <p class="m-0 font-semibold">На жаль, у нашій базі про це нічого немає</p>
    <p class="mt-1 mb-0 text-muted">
      Ми не вигадуємо відповідей: показуємо лише те, що є в джерелах.
    </p>
    <button type="button" class="btn mt-3" (click)="ctx.searchSimilar()">
      Пошукати схожі матеріали
    </button>
  </article>`,
})
export class NotFoundBlock {
  readonly props = input.required<BlockProps<'not_found'>>();
  protected readonly ctx = inject(AnswerContext);
}
