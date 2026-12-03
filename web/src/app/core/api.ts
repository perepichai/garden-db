import { HttpClient } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { appConfig } from './config';
import {
  CropRow,
  FACET_PARAMS,
  FacetKey,
  FacetRow,
  SearchRow,
  SearchState,
  SourceRow,
} from './search.model';

/** Read-only access to the public API (search functions and the explicitly granted columns). */
@Service()
export class Api {
  private readonly http = inject(HttpClient);
  private readonly base = `${appConfig.supabaseUrl}/rest/v1/`;

  static filtersPayload(state: SearchState): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const key of Object.keys(FACET_PARAMS) as FacetKey[]) {
      const v = state.filters[key];
      if (v?.length) out[FACET_PARAMS[key].rpc] = v;
    }
    return out;
  }

  search(state: SearchState, limit: number): Observable<SearchRow[]> {
    return this.http.post<SearchRow[]>(this.base + 'rpc/search_documents', {
      query_text: state.q,
      filters: Api.filtersPayload(state),
      result_limit: limit,
    });
  }

  facets(state: SearchState): Observable<FacetRow[]> {
    return this.http.post<FacetRow[]>(this.base + 'rpc/search_facets', {
      query_text: state.q,
      filters: Api.filtersPayload(state),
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
