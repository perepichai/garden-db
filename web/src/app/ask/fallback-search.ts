import { Component, inject, input, linkedSignal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { SearchResults } from '../ui/search-results';

/**
 * The fallback of the AI page (CLAUDE.md «Agentic UI v1»): when no AI answer can be given (limits, `ai_unavailable`),
 * the same question goes to the `search` gate and the results list of the search page is shown. No facets, no filters,
 * nothing in the URL; degraded / 429 / «база недоступна» behave as on the search page (gdb-search-results).
 */
@Component({
  selector: 'gdb-fallback-search',
  imports: [SearchResults],
  host: { class: 'block' },
  template: `<gdb-search-results
    [response]="results.hasValue() ? results.value() : undefined"
    [loading]="results.isLoading()"
    [error]="results.error()"
    [limit]="limit()"
    (retry)="results.reload()"
    (loadMore)="moreResults()"
  />`,
})
export class FallbackSearch {
  private readonly api = inject(Api);

  readonly question = input.required<string>();

  /** Back to the first page for every new question. */
  protected readonly limit = linkedSignal<string, number>({
    source: this.question,
    computation: () => appConfig.pageSize,
  });

  protected readonly results = rxResource({
    params: () => ({ q: this.question(), limit: this.limit() }),
    stream: ({ params }) => this.api.search({ q: params.q, filters: {} }, params.limit),
  });

  protected moreResults(): void {
    this.limit.set(appConfig.maxPageSize);
  }
}
