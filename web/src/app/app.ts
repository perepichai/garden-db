import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { appConfig } from './core/config';

@Component({
  selector: 'gdb-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <a
      class="absolute -top-12 left-2 z-10 rounded-md bg-accent px-3 py-2 text-accent-contrast focus:top-2"
      href="#main"
      >До основного змісту</a
    >
    <header class="border-b border-line bg-surface">
      <div
        class="mx-auto flex min-h-14 w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-4"
      >
        <a class="text-lg font-bold text-ink no-underline" routerLink="/">{{ name }}</a>
        <nav class="flex gap-4" aria-label="Основна навігація">
          <a
            class="border-b-2 border-transparent px-0.5 py-1.5 text-muted no-underline hover:border-accent hover:text-ink"
            routerLink="/"
            routerLinkActive="border-accent! text-ink!"
            [routerLinkActiveOptions]="{ exact: true }"
            >Запитати</a
          >
          <a
            class="border-b-2 border-transparent px-0.5 py-1.5 text-muted no-underline hover:border-accent hover:text-ink"
            routerLink="/about"
            routerLinkActive="border-accent! text-ink!"
            >Про проєкт</a
          >
        </nav>
      </div>
    </header>
    <main
      id="main"
      class="mx-auto min-h-[60vh] w-full max-w-6xl px-4 pt-5 pb-10 focus:outline-none"
      tabindex="-1"
    >
      <router-outlet />
    </main>
    <footer class="border-t border-line py-4 text-sm text-muted">
      <div class="mx-auto w-full max-w-6xl px-4">
        Неофіційний агрегатор. Не агрономічна порада. Завжди перевіряйте оригінали за посиланнями.
      </div>
    </footer>
  `,
})
export class App {
  protected readonly name = appConfig.siteName;
}
