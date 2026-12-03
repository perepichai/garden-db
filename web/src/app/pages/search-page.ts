import { Component, computed, inject, linkedSignal, resource } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { safeHttpsUrl, toSegments } from '../core/highlight';
import { FACET_PARAMS, FacetKey, FacetRow, SearchRow, SearchState } from '../core/models';

const FACET_ORDER: FacetKey[] = ['source', 'crop', 'doc_type', 'category', 'variety', 'rootstock'];
/** A filter value from the URL: 1-80 characters, no control characters, no markup-significant characters. */
function isValidValue(v: string): boolean {
  if (v.length < 1 || v.length > 80) return false;
  for (const ch of v) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || ch === '<' || ch === '>' || ch === '"') return false;
  }
  return true;
}

@Component({
  selector: 'gdb-search-page',
  imports: [RouterLink],
  templateUrl: './search-page.html',
})
export class SearchPage {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly examples = appConfig.exampleQueries;
  protected readonly facetTitles = FACET_PARAMS;

  private readonly params = toSignal(this.route.queryParamMap, { requireSync: true });

  /** The whole search state lives in the URL (English keys and slugs). */
  protected readonly state = computed<SearchState>(() => {
    const p = this.params();
    const filters: SearchState['filters'] = {};
    for (const key of FACET_ORDER) {
      const raw = p.get(FACET_PARAMS[key].param);
      if (!raw) continue;
      const vals = raw
        .split(',')
        .map((s) => s.trim())
        .filter(isValidValue)
        .slice(0, 20);
      if (vals.length) filters[key] = vals;
    }
    return { q: (p.get('q') ?? '').trim().slice(0, 500), filters };
  });

  protected readonly hasQuery = computed(() => this.state().q.length > 0);

  /** Back to the first page whenever the search state changes. */
  protected readonly limit = linkedSignal<SearchState, number>({
    source: this.state,
    computation: () => appConfig.pageSize,
  });

  protected readonly crops = resource({ loader: ({ abortSignal }) => this.api.crops(abortSignal) });

  protected readonly results = resource({
    params: () => (this.hasQuery() ? { state: this.state(), limit: this.limit() } : undefined),
    loader: ({ params, abortSignal }) => this.api.search(params.state, params.limit, abortSignal),
  });

  protected readonly facets = resource({
    params: () => (this.hasQuery() ? this.state() : undefined),
    loader: ({ params, abortSignal }) => this.api.facets(params, abortSignal),
  });

  protected readonly rows = computed<SearchRow[]>(() =>
    this.results.hasValue() ? this.results.value() : [],
  );
  protected readonly canLoadMore = computed(
    () => this.rows().length >= this.limit() && this.limit() < appConfig.maxPageSize,
  );
  protected readonly unavailable = computed(() =>
    this.hasQuery() ? this.results.error() !== undefined : this.crops.error() !== undefined,
  );

  protected readonly facetGroups = computed(() => {
    const all = this.facets.hasValue() ? this.facets.value() : [];
    return FACET_ORDER.map((key) => ({ key, items: all.filter((f) => f.facet === key) })).filter(
      (g) => g.items.length > 0,
    );
  });

  protected readonly activeCount = computed(() =>
    Object.values(this.state().filters).reduce((n, v) => n + (v?.length ?? 0), 0),
  );

  protected readonly segments = toSegments;
  protected readonly link = safeHttpsUrl;

  protected submit(event: Event, value: string): void {
    event.preventDefault();
    this.navigate({ q: value.trim().slice(0, 500), filters: {} });
  }

  protected selected(key: FacetKey, value: string): boolean {
    return this.state().filters[key]?.includes(value) ?? false;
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

  protected typeLabel(t: string): string {
    return t === 'answer' ? 'Відповідь автора' : t === 'transcript' ? 'Фрагмент відео' : t;
  }

  protected clock(sec: number | null): string {
    if (sec === null) return '';
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }

  protected dateLabel(d: string | null, approx: boolean): string {
    if (!d) return '';
    const [y, m] = d.split('-');
    return `${approx ? '≈' : ''}${m}.${y}`;
  }

  protected retry(): void {
    this.results.reload();
    this.facets.reload();
    this.crops.reload();
  }

  private navigate(s: SearchState): void {
    const queryParams: Record<string, string | null> = { q: s.q || null };
    for (const key of FACET_ORDER) {
      const v = s.filters[key];
      queryParams[FACET_PARAMS[key].param] = v?.length ? v.join(',') : null;
    }
    void this.router.navigate([], { queryParams });
  }
}
