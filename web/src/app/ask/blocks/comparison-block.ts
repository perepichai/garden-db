import { Component, computed, input } from '@angular/core';
import type { BlockProps } from '@ui-catalog/schemas';
import { ClaimGroup } from './claim-group';

/**
 * `comparison`: 2–4 subjects side by side, one row per attribute (config key → server label) or free label. A subject
 * without claims in a row shows «—» («немає даних» for screen readers). Shared conditions (`context`, e.g. a rootstock)
 * are a line above the table; they carry no facts. The table scrolls sideways on narrow screens (the region is
 * `relative`, so the absolutely positioned sr-only text stays inside it and does not widen the page).
 */
@Component({
  selector: 'gdb-comparison-block',
  imports: [ClaimGroup],
  template: `<article
    class="block-card"
    data-testid="block"
    data-view="comparison"
    [attr.data-crop]="props().crop"
  >
    <h2 class="mt-0 mb-1 text-lg">{{ title() }}</h2>
    @if (conditions(); as conditions) {
      <p class="mt-0 mb-2 text-sm text-muted" data-testid="context">Умови: {{ conditions }}</p>
    }
    <div class="relative overflow-x-auto" role="region" tabindex="0" [attr.aria-label]="title()">
      <table class="w-full border-collapse text-left align-top">
        <thead>
          <tr>
            <td class="p-2"></td>
            @for (s of props().subjects; track s) {
              <th scope="col" class="min-w-40 border-b border-line p-2 font-semibold">{{ s }}</th>
            }
          </tr>
        </thead>
        <tbody>
          @for (r of rows(); track $index) {
            <tr data-testid="row" [attr.data-key]="r.key ?? null">
              <th
                scope="row"
                class="border-b border-line p-2 align-top text-sm font-semibold text-muted"
              >
                {{ r.label }}
              </th>
              @for (cell of r.cells; track $index) {
                <td class="border-b border-line p-2 align-top" data-testid="cell">
                  @if (cell) {
                    <gdb-claim-group [ids]="cell.claim_ids" [status]="cell.status" />
                  } @else {
                    <span class="text-muted" aria-hidden="true">—</span>
                    <span class="sr-only">немає даних</span>
                  }
                </td>
              }
            </tr>
          }
        </tbody>
      </table>
    </div>
  </article>`,
})
export class ComparisonBlock {
  readonly props = input.required<BlockProps<'comparison'>>();

  protected readonly title = computed(() => this.props().subjects.join(' / '));
  /** The shared conditions as one string, or null when there are none. */
  protected readonly conditions = computed(() => this.props().context?.join(', ') || null);
  /** Cells in the column order of `subjects`; null for a subject the row does not mention or has no data for. */
  protected readonly rows = computed(() => {
    const { subjects, rows } = this.props();
    return rows.map((r) => ({
      key: r.key,
      label: r.label,
      cells: subjects.map((s) => {
        const cell = r.cells.find((c) => c.subject === s);
        return cell && cell.status !== 'not_found' && cell.claim_ids.length > 0 ? cell : null;
      }),
    }));
  });
}
