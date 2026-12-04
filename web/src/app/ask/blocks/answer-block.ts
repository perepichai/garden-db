import { Component, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { ClaimView } from '../claim';

/**
 * `answer`: the claims as short paragraphs, each with its source chip. `emphasis: 'timing'` has no visual difference in
 * v1 (owner decision 2026-12-04: no «Коли» label); it is kept on the element for tests and later use.
 */
@Component({
  selector: 'gdb-answer-block',
  imports: [ClaimView],
  template: `<article
    class="block-card"
    data-testid="block"
    data-view="answer"
    [attr.data-emphasis]="props().emphasis ?? null"
  >
    @for (id of props().claim_ids; track id) {
      <p class="my-2" data-testid="claim"><gdb-claim [id]="id" /></p>
    }
  </article>`,
})
export class AnswerBlock {
  readonly props = input.required<BlockProps<'answer'>>();
}
