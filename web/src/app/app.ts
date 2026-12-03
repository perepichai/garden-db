import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { appConfig } from './core/config';

@Component({
  selector: 'gdb-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <a class="skip-link" href="#main">До основного змісту</a>
    <header class="site-header">
      <div class="container bar">
        <a class="brand" routerLink="/">{{ name }}</a>
        <nav aria-label="Основна навігація">
          <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"
            >Пошук</a
          >
          <a routerLink="/about" routerLinkActive="active">Про проєкт</a>
        </nav>
      </div>
    </header>
    <main id="main" class="container" tabindex="-1">
      <router-outlet />
    </main>
    <footer class="site-footer">
      <div class="container">
        Неофіційний агрегатор. Не агрономічна порада. Завжди перевіряйте оригінали за посиланнями.
      </div>
    </footer>
  `,
})
export class App {
  protected readonly name = appConfig.siteName;
}
