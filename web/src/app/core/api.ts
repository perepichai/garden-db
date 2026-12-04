import { HttpClient } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { appConfig } from './config';
import {
  CropRow,
  FACET_PARAMS,
  FacetKey,
  SearchResponse,
  SearchState,
  SourceRow,
} from './search.model';

/** Read-only access to the public API: the `search` Edge Function (the only public search gate) and the explicitly granted columns. */
@Service()
export class Api {
  private readonly http = inject(HttpClient);
  private readonly base = `${appConfig.supabaseUrl}/rest/v1/`;
  private readonly searchUrl = `${appConfig.supabaseUrl}/functions/v1/search`;

  static filtersPayload(state: SearchState): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const key of Object.keys(FACET_PARAMS) as FacetKey[]) {
      const v = state.filters[key];
      if (v?.length) out[FACET_PARAMS[key].rpc] = v;
    }
    return out;
  }

  /** One request returns the results AND the facets (one query vector, one rate-limit hit). */
  search(state: SearchState, limit: number): Observable<SearchResponse> {
    return this.http.post<SearchResponse>(this.searchUrl, {
      action: 'search',
      q: state.q,
      filters: Api.filtersPayload(state),
      limit,
    });
  }

  crops(): Observable<CropRow[]> {
    return this.http.get<CropRow[]>(
      this.base + 'crops?select=slug,label_uk&is_active=eq.true&order=sort_order',
    );
  }

  sources(): Observable<SourceRow[]> {
    // explicit columns: anonymous column grants are minimal, `select=*` is rejected by design
    return this.http.get<SourceRow[]>(
      this.base + 'sources?select=id,name,type,url,attribution_text,collected_at&order=name',
    );
  }
}
