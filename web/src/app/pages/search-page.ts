import { Component, computed, inject, linkedSignal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormField, form, maxLength, submit } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { Card, toCard } from '../core/cards';
import { RateLimitedError } from '../core/errors';
import { FACET_ORDER, parseSearchState, toQueryParams } from '../core/search-state';
import { FACET_PARAMS, FacetRow, SearchState } from '../core/search.model';

@Component({
  selector: 'gdb-search-page',
  imports: [RouterLink, FormField],
  templateUrl: './search-page.html',
})
export class SearchPage {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  protected readonly examples = appConfig.exampleQueries;
  protected readonly facetTitles = FACET_PARAMS;

  /** The whole search state lives in the URL. */
  protected readonly state = computed<SearchState>(() => {
    const p = this.params();
    return parseSearchState((name) => p.get(name));
  });
  protected readonly hasQuery = computed(() => this.state().q.length > 0);

  /** The search box (Signal Forms): follows the URL, writes back to it on submit. */
  protected readonly searchModel = linkedSignal(() => ({ q: this.state().q }));
  protected readonly searchForm = form(this.searchModel, (path) => {
    maxLength(path.q, 500, { message: 'Не більше 500 символів' });
  });

  /** Back to the first page whenever the search state changes. */
  protected readonly limit = linkedSignal<SearchState, number>({
    source: this.state,
    computation: () => appConfig.pageSize,
  });

  protected readonly crops = rxResource({ stream: () => this.api.crops() });

  protected readonly results = rxResource({
    params: () => (this.hasQuery() ? { state: this.state(), limit: this.limit() } : undefined),
    stream: ({ params }) => this.api.search(params.state, params.limit),
  });

  /** One request for results + facets. */
  /** One precomputed view-model per result: the template does no work of its own. */
  protected readonly cards = computed<Card[]>(() =>
    this.results.hasValue() ? this.results.value().rows.map(toCard) : [],
  );
  protected readonly canLoadMore = computed(
    () => this.cards().length >= this.limit() && this.limit() < appConfig.maxPageSize,
  );
  protected readonly rateLimited = computed(() => this.results.error() instanceof RateLimitedError);
  protected readonly unavailable = computed(() =>
    this.hasQuery()
      ? this.results.error() !== undefined && !this.rateLimited()
      : this.crops.error() !== undefined,
  );
  /** True when the query vector was not used (budget spent or provider trouble): the UI shows a note. */
  protected readonly degraded = computed(
    () => this.results.hasValue() && this.results.value().degraded,
  );

  protected readonly facetGroups = computed(() => {
    const all = this.results.hasValue() ? this.results.value().facets : [];
    const chosen = this.state().filters;
    return FACET_ORDER.map((key) => ({
      key,
      items: all
        .filter((f) => f.facet === key)
        .map((f) => ({ ...f, checked: chosen[key]?.includes(f.value) ?? false })),
    })).filter((g) => g.items.length > 0);
  });

  protected readonly activeCount = computed(() =>
    Object.values(this.state().filters).reduce((n, v) => n + (v?.length ?? 0), 0),
  );

  protected onSubmit(event: Event): void {
    event.preventDefault();
    void submit(this.searchForm, async () => {
      this.navigate({ q: this.searchModel().q.trim(), filters: {} });
    });
  }

  protected toggle(f: FacetRow): void {
    const s = this.state();
    const cur = s.filters[f.facet] ?? [];
    const next = cur.includes(f.value) ? cur.filter((v) => v !== f.value) : [...cur, f.value];
    this.navigate({ q: s.q, filters: { ...s.filters, [f.facet]: next } });
  }

  protected clearFilters(): void {
    this.navigate({ q: this.state().q, filters: {} });
  }

  protected moreResults(): void {
    this.limit.set(appConfig.maxPageSize);
  }

  protected cropQuery(label: string, slug: string): Record<string, string> {
    return { q: label, crop: slug };
  }

  protected retry(): void {
    this.results.reload();
    this.crops.reload();
  }

  private navigate(s: SearchState): void {
    void this.router.navigate([], { queryParams: toQueryParams(s) });
  }
}
