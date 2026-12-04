import { NgComponentOutlet } from '@angular/common';
import { Component, computed, input, resource } from '@angular/core';
import type { Block } from '@ui-catalog/schemas';
import { blockRegistry } from './registry';

/** One block: loads its component from the registry (lazy chunk) and renders it with its props. */
@Component({
  selector: 'gdb-block-host',
  imports: [NgComponentOutlet],
  host: { class: 'block' },
  // error() is checked first: value() throws while the resource is in the error state.
  template: `@if (component.error()) {
      <p class="notice text-sm" role="alert" data-testid="block-failed">
        Не вдалося показати частину відповіді. Оновіть сторінку.
      </p>
    } @else if (component.hasValue()) {
      <ng-container *ngComponentOutlet="component.value(); inputs: inputs()" />
    }`,
})
export class BlockHost {
  readonly block = input.required<Block>();

  protected readonly component = resource({
    params: () => this.block().view,
    loader: ({ params }) => blockRegistry[params].load(),
  });
  protected readonly inputs = computed(() => blockRegistry[this.block().view].inputs(this.block()));
}
