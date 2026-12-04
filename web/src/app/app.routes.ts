import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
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
