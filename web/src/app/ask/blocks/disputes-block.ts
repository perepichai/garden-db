import { Component, computed, inject, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { AnswerContext } from '../answer-context';
import { DISPUTED, disputesAdvice } from '../ask-copy';
import { ClaimView } from '../claim';

/**
 * `disputes`: the topic and every position with its sources, no verdict; then «Відкрийте обидва джерела й вирішіть
 * самі.» Only published, visible disputes reach the client (server rule).
 */
@Component({
  selector: 'gdb-disputes-block',
  imports: [ClaimView],
  template: `<article class="block-card" data-testid="block" data-view="disputes">
    <h2 class="mt-0 mb-2 text-lg">{{ props().topic }}</h2>
    <div class="note">
      <p class="m-0 text-sm font-semibold">{{ disputed }}</p>
      <ul class="my-1 grid list-outside list-disc gap-2 pl-5">
        @for (p of props().positions; track $index) {
          <li data-testid="position">
            @for (id of p.claim_ids; track id) {
              <p class="my-0" data-testid="claim"><gdb-claim [id]="id" /></p>
            }
          </li>
        }
      </ul>
    </div>
    <p class="mt-2 mb-0 text-sm text-muted" data-testid="advice">{{ advice() }}</p>
  </article>`,
})
export class DisputesBlock {
  readonly props = input.required<BlockProps<'disputes'>>();

  private readonly ctx = inject(AnswerContext);

  protected readonly disputed = DISPUTED;
  /** Worded by the number of different sources behind all positions. */
  protected readonly advice = computed(() => {
    const ids = this.props()
      .positions.flatMap((p) => p.claim_ids)
      .flatMap((id) => {
        const claim = this.ctx.claim(id);
        return claim ? this.ctx.sourcesOf(claim).map((s) => s.id) : [];
      });
    return disputesAdvice(new Set(ids).size);
  });
}
