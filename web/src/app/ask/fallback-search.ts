import { Component, computed, inject, input, linkedSignal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { SearchResponse } from '../core/search.model';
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
    [response]="response()"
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

  /** Which request this is: a new number searches again even when the question text is the same. */
  readonly attempt = input.required<number>();

  private readonly request = computed(() => ({ q: this.question(), attempt: this.attempt() }));

  /** Back to the first page for every new request. */
  protected readonly limit = linkedSignal<{ q: string }, number>({
    source: this.request,
    computation: () => appConfig.pageSize,
  });

  protected readonly results = rxResource({
    params: () => ({ ...this.request(), limit: this.limit() }),
    stream: ({ params }) => this.api.search({ q: params.q, filters: {} }, params.limit),
  });

  protected readonly response = computed<SearchResponse | undefined>(() =>
    this.results.hasValue() ? this.results.value() : undefined,
  );

  protected moreResults(): void {
    this.limit.set(appConfig.maxPageSize);
  }
}
