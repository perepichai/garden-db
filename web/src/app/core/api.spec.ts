import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api } from './api';
import { appConfig } from './config';
import { DbUnavailableError } from './errors';
import { supabaseInterceptor } from './supabase.interceptor';

describe('Api + supabaseInterceptor', () => {
  let api: Api;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([supabaseInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    api = TestBed.inject(Api);
    http = TestBed.inject(HttpTestingController);
  });

  it('posts the search with filters mapped to RPC keys and sends the publishable key', async () => {
    const p = firstValueFrom(
      api.search({ q: 'калій', filters: { crop: ['peach'], doc_type: ['answer'] } }, 20),
    );
    const req = http.expectOne(`${appConfig.supabaseUrl}/rest/v1/rpc/search_documents`);
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('apikey')).toBe(appConfig.supabasePublishableKey);
    expect(req.request.body).toEqual({
      query_text: 'калій',
      filters: { crops: ['peach'], doc_types: ['answer'] },
      result_limit: 20,
    });
    req.flush([]);
    expect(await p).toEqual([]);
  });

  it('requests explicit columns for sources (select=* is denied by design)', () => {
    api.sources().subscribe();
    const req = http.expectOne((r) => r.url.includes('/rest/v1/sources?'));
    expect(req.request.url).toContain('select=id,name,type,url,attribution_text,collected_at');
    expect(req.request.url).not.toContain('select=*');
    req.flush([]);
  });

  it('turns any server error into DbUnavailableError', async () => {
    const p = firstValueFrom(api.facets({ q: 'x', filters: {} }));
    http
      .expectOne((r) => r.url.endsWith('rpc/search_facets'))
      .flush('boom', { status: 500, statusText: 'x' });
    await expect(p).rejects.toBeInstanceOf(DbUnavailableError);
  });

  it('turns a network failure into DbUnavailableError', async () => {
    const p = firstValueFrom(api.crops());
    http.expectOne((r) => r.url.includes('/crops')).error(new ProgressEvent('error'));
    await expect(p).rejects.toBeInstanceOf(DbUnavailableError);
  });

  it('does not touch other hosts', () => {
    TestBed.inject(HttpClient).get('https://example.com/x').subscribe();
    const req = http.expectOne('https://example.com/x');
    expect(req.request.headers.has('apikey')).toBe(false);
    req.flush({});
  });
});

describe('Api.filtersPayload', () => {
  it('skips empty filters', () => {
    expect(Api.filtersPayload({ q: 'x', filters: { crop: [], variety: ['Summit'] } })).toEqual({
      varieties: ['Summit'],
    });
  });
});
