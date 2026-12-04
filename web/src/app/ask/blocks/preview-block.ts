import { Component, computed, input } from '@angular/core';
import type { Block } from '@ui-catalog/schemas';
import { previewBlock } from '../answer-preview';
import { ClaimView } from '../claim';

/** TEMPORARY (until PR 7): a structured block as a simple card with a title and its claims. */
@Component({
  selector: 'gdb-preview-block',
  imports: [ClaimView],
  template: `<article class="block-card" data-testid="block" [attr.data-view]="view().view">
    @if (view().title; as title) {
      <h2 class="mt-0 text-lg">{{ title }}</h2>
    }
    @for (id of view().claimIds; track id) {
      <p class="my-2" data-testid="claim"><gdb-claim [id]="id" /></p>
    }
  </article>`,
})
export class PreviewBlock {
  readonly block = input.required<Block>();
  protected readonly view = computed(() => previewBlock(this.block()));
}
