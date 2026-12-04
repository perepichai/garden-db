import { Component, computed, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { missingLine } from '../ask-copy';
import { ClaimGroup } from './claim-group';

/**
 * `variety_card`: the variety name and its attributes (labels come from the server's crop config, so this component
 * knows nothing crop-specific). Attributes without claims (not_found) are collapsed into ONE line at the bottom:
 * «Немає даних про: плід, S-алелі.»
 */
@Component({
  selector: 'gdb-variety-card-block',
  imports: [ClaimGroup],
  template: `<article
    class="block-card"
    data-testid="block"
    data-view="variety_card"
    [attr.data-crop]="props().crop"
  >
    <h2 class="mt-0 mb-2 text-lg">{{ props().variety }}</h2>
    @if (known().length > 0) {
      <dl class="m-0 grid gap-3">
        @for (a of known(); track a.key) {
          <div data-testid="attribute" [attr.data-key]="a.key">
            <dt class="text-sm font-semibold text-muted">{{ a.label }}</dt>
            <dd class="m-0"><gdb-claim-group [ids]="a.claim_ids" [status]="a.status" /></dd>
          </div>
        }
      </dl>
    }
    @if (missing(); as missing) {
      <p class="mt-3 mb-0 text-sm text-muted" data-testid="missing">{{ missing }}</p>
    }
  </article>`,
})
export class VarietyCardBlock {
  readonly props = input.required<BlockProps<'variety_card'>>();

  private readonly isMissing = (a: { status: string; claim_ids: string[] }) =>
    a.status === 'not_found' || a.claim_ids.length === 0;
  protected readonly known = computed(() =>
    this.props().attributes.filter((a) => !this.isMissing(a)),
  );
  /** «Немає даних про: …» for the attributes without data, or null when every one is known. */
  protected readonly missing = computed(() => {
    const labels = this.props()
      .attributes.filter(this.isMissing)
      .map((a) => a.label);
    return labels.length > 0 ? missingLine(labels) : null;
  });
}
