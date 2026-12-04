import { Component, computed, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { ClaimGroup } from './claim-group';

/** `value_list`: a label («Запилювачі») and its values, each backed by its claims with source chips. */
@Component({
  selector: 'gdb-value-list-block',
  imports: [ClaimGroup],
  template: `<article class="block-card" data-testid="block" data-view="value_list">
    <h2 class="mt-0 mb-2 text-lg">{{ props().label }}</h2>
    <ul class="m-0 grid list-none gap-3 p-0">
      @for (item of items(); track $index) {
        <li data-testid="item">
          <p class="m-0 font-semibold">{{ item.value }}</p>
          <gdb-claim-group [ids]="item.claim_ids" [status]="item.status" />
        </li>
      }
    </ul>
  </article>`,
})
export class ValueListBlock {
  readonly props = input.required<BlockProps<'value_list'>>();

  /** An item without a status is a confirmed one. */
  protected readonly items = computed(() =>
    this.props().items.map((i) => ({ ...i, status: i.status ?? ('confirmed' as const) })),
  );
}
