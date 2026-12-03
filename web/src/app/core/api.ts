import { Service } from '@angular/core';
import { appConfig } from './config';
import {
  CropRow,
  FACET_PARAMS,
  FacetKey,
  FacetRow,
  SearchRow,
  SearchState,
  SourceRow,
} from './models';

/** Thrown for any network/timeout/server problem; the UI shows one friendly message. */
export class DbUnavailableError extends Error {
  constructor() {
    super('db-unavailable');
  }
}

@Service()
export class Api {
  private readonly base = `${appConfig.supabaseUrl}/rest/v1/`;

  private async request<T>(path: string, init: RequestInit, outer?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(appConfig.requestTimeoutMs);
    const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        ...init,
        signal,
        headers: {
          apikey: appConfig.supabasePublishableKey,
          'content-type': 'application/json',
        },
      });
    } catch (e) {
      if (outer?.aborted) throw e; // the caller cancelled: not an outage
      throw new DbUnavailableError();
    }
    if (!res.ok) throw new DbUnavailableError();
    try {
      return (await res.json()) as T;
    } catch {
      throw new DbUnavailableError();
    }
  }

  private filtersPayload(state: SearchState): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const key of Object.keys(FACET_PARAMS) as FacetKey[]) {
      const v = state.filters[key];
      if (v?.length) out[FACET_PARAMS[key].rpc] = v;
    }
    return out;
  }

  search(state: SearchState, limit: number, signal?: AbortSignal): Promise<SearchRow[]> {
    return this.request<SearchRow[]>(
      'rpc/search_documents',
      {
        method: 'POST',
        body: JSON.stringify({
          query_text: state.q,
          filters: this.filtersPayload(state),
          result_limit: limit,
        }),
      },
      signal,
    );
  }

  facets(state: SearchState, signal?: AbortSignal): Promise<FacetRow[]> {
    return this.request<FacetRow[]>(
      'rpc/search_facets',
      {
        method: 'POST',
        body: JSON.stringify({ query_text: state.q, filters: this.filtersPayload(state) }),
      },
      signal,
    );
  }

  crops(signal?: AbortSignal): Promise<CropRow[]> {
    return this.request<CropRow[]>(
      'crops?select=slug,label_uk&is_active=eq.true&order=sort_order',
      { method: 'GET' },
      signal,
    );
  }

  sources(signal?: AbortSignal): Promise<SourceRow[]> {
    // explicit columns: anonymous column grants are minimal, `select=*` is rejected by design
    return this.request<SourceRow[]>(
      'sources?select=id,name,type,url,attribution_text,collected_at&order=name',
      { method: 'GET' },
      signal,
    );
  }
}
