import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';

/** Links saved before the AI page took `#/` (`#/?q=…&crop=…`) still open the search with the same parameters. */
export const legacySearchRedirect: CanActivateFn = (route) =>
  route.queryParamMap.has('q')
    ? inject(Router).createUrlTree(['/search'], { queryParams: route.queryParams })
    : true;

export const routes: Routes = [
  {
    // Home: the AI question page (CLAUDE.md «Agentic UI v1»)
    path: '',
    pathMatch: 'full',
    title: 'Запитати',
    canActivate: [legacySearchRedirect],
    loadComponent: () => import('./ask/ask-page').then((m) => m.AskPage),
  },
  {
    // The regular search stays reachable (links from the AI page, shared URLs) but is not in the navigation
    path: 'search',
    title: 'Пошук',
    loadComponent: () => import('./pages/search-page').then((m) => m.SearchPage),
  },
  {
    path: 'about',
    title: 'Про проєкт',
    loadComponent: () => import('./pages/about-page').then((m) => m.AboutPage),
  },
  { path: '**', redirectTo: '' },
];
