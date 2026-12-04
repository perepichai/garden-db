import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    // Home: the AI question page (CLAUDE.md «Agentic UI v1»)
    path: '',
    pathMatch: 'full',
    title: 'Запитати',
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
