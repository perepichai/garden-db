import { Component, input } from '@angular/core';
import type { ATTRIBUTE_STATUSES } from '@ui-catalog/schemas';
import { DISPUTED } from '../ask-copy';
import { ClaimView } from '../claim';

type Status = (typeof ATTRIBUTE_STATUSES)[number];

/**
 * The claims behind ONE value (a variety attribute, a comparison cell, a list item), worded by its status. The status
 * itself is never shown as a label (CLAUDE.md «Attribute status»):
 * - confirmed → the claims, each with its chip;
 * - conditional → «[значення], якщо [умова]» + chip;
 * - disputed → a soft note «Джерела кажуть різне:» with each version and its chip.
 * not_found values are not rendered here (each block shows them its own way).
 */
@Component({
  selector: 'gdb-claim-group',
  imports: [ClaimView],
  host: { '[attr.data-status]': 'status()' },
  template: `@if (status() === 'disputed') {
      <div class="note" data-testid="disputed">
        <p class="m-0 text-sm font-semibold">{{ disputed }}</p>
        <ul class="my-1 grid list-outside list-disc gap-1 pl-5">
          @for (id of ids(); track id) {
            <li data-testid="claim"><gdb-claim [id]="id" /></li>
          }
        </ul>
      </div>
    } @else {
      @for (id of ids(); track id) {
        <p class="my-1" data-testid="claim">
          <gdb-claim [id]="id" [conditional]="status() === 'conditional'" />
        </p>
      }
    }`,
})
export class ClaimGroup {
  readonly ids = input.required<readonly string[]>();
  readonly status = input<Status>('confirmed');

  protected readonly disputed = DISPUTED;
}
