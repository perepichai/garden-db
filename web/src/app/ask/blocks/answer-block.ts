import { Component, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { ClaimView } from '../claim';

/** `answer`: the claims as short paragraphs, each with its source chip. `emphasis: 'timing'` only adds a label. */
@Component({
  selector: 'gdb-answer-block',
  imports: [ClaimView],
  template: `<article
    class="block-card"
    data-testid="block"
    data-view="answer"
    [attr.data-emphasis]="props().emphasis ?? null"
  >
    @if (props().emphasis === 'timing') {
      <p class="m-0 mb-1 text-sm font-semibold text-muted">Коли</p>
    }
    @for (id of props().claim_ids; track id) {
      <p class="my-2" data-testid="claim"><gdb-claim [id]="id" /></p>
    }
  </article>`,
})
export class AnswerBlock {
  readonly props = input.required<BlockProps<'answer'>>();
}
