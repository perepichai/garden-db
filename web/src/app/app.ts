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
  styles: `
    .container {
      width: min(100%, 72rem);
      margin-inline: auto;
      padding-inline: 16px;
    }

    .skip-link {
      position: absolute;
      left: 8px;
      top: -48px;
      background: var(--accent);
      color: var(--accent-contrast);
      padding: 8px 12px;
      border-radius: 6px;
      z-index: 10;

      &:focus {
        top: 8px;
      }
    }

    .site-header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);

      .bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        min-height: 56px;
        flex-wrap: wrap;
      }

      .brand {
        font-weight: 700;
        font-size: 1.15rem;
        color: var(--text);
        text-decoration: none;
      }

      nav {
        display: flex;
        gap: 16px;
      }

      nav a {
        color: var(--muted);
        text-decoration: none;
        padding: 6px 2px;
        border-bottom: 2px solid transparent;
      }

      nav a.active,
      nav a:hover {
        color: var(--text);
        border-bottom-color: var(--accent);
      }
    }

    main {
      padding-block: 20px 40px;
      min-height: 60vh;

      &:focus {
        outline: none;
      }
    }

    .site-footer {
      border-top: 1px solid var(--border);
      color: var(--muted);
      font-size: 0.875rem;
      padding-block: 16px;
    }
  `,
})
export class App {
  protected readonly name = appConfig.siteName;
}
