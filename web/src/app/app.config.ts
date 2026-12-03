import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withHashLocation } from '@angular/router';
import { routes } from './app.routes';
import { supabaseInterceptor } from './core/supabase.interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideHttpClient(withInterceptors([supabaseInterceptor])),
    // Hash routing: direct links never 404 on GitHub Pages
    provideRouter(routes, withHashLocation()),
  ],
};
