import { Component, computed, input, output } from '@angular/core';
import { Card, toCard } from '../core/cards';
import { appConfig } from '../core/config';
import { RateLimitedError } from '../core/errors';
import { SearchResponse } from '../core/search.model';

/**
 * The results list of the `search` gate: cards, the «degraded» note, 429 and «база недоступна» messages, «Показати
 * більше». Presentational: the caller owns the request (one request gives rows + facets on the search page; the AI
 * page reuses this list as the fallback search, without facets). Source-neutral: no source names in the copy
 * (sources are data, not code).
 */
@Component({
  selector: 'gdb-search-results',
  templateUrl: './search-results.html',
})
export class SearchResults {
  /** The last successful reply; undefined while the first request runs or after an error. */
  readonly response = input<SearchResponse>();
  readonly loading = input(false);
  /** The request error, if any (RateLimitedError → «Забагато запитів», anything else → «База недоступна»). */
  readonly error = input<unknown>();
  /** The requested page size: «Показати більше» appears while a full page came back and the cap is not reached. */
  readonly limit = input<number>(appConfig.pageSize);
  /** The caller shows filters (the search page): the empty-result hint then also suggests removing them. */
  readonly withFilters = input(false);

  readonly retry = output();
  readonly loadMore = output();

  /** One precomputed view-model per result: the template does no work of its own. */
  protected readonly cards = computed<Card[]>(() => this.response()?.rows.map(toCard) ?? []);
  protected readonly canLoadMore = computed(
    () => this.cards().length >= this.limit() && this.limit() < appConfig.maxPageSize,
  );
  protected readonly rateLimited = computed(() => this.error() instanceof RateLimitedError);
  protected readonly failed = computed(() => this.error() !== undefined);
  /** True when the query vector was not used (budget spent or provider trouble). */
  protected readonly degraded = computed(() => this.response()?.degraded ?? false);
}
