import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { catchError, throwError, timeout } from 'rxjs';
import { appConfig } from './config';
import { DbUnavailableError, RateLimitedError } from './errors';

/**
 * Requests to the Supabase REST API: adds the publishable key, applies the request timeout and turns
 * every failure (offline, timeout, 4xx/5xx) into one DbUnavailableError, except 429 (RateLimitedError). Other URLs pass through.
 */
export const supabaseInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(appConfig.supabaseUrl)) return next(req);
  return next(req.clone({ setHeaders: { apikey: appConfig.supabasePublishableKey } })).pipe(
    timeout(appConfig.requestTimeoutMs),
    catchError((e: unknown) =>
      throwError(() =>
        e instanceof HttpErrorResponse && e.status === 429
          ? new RateLimitedError()
          : new DbUnavailableError(),
      ),
    ),
  );
};
