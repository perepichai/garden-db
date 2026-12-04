import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api } from '../core/api';
import { DbUnavailableError } from '../core/errors';
import { AboutPage, collectedLabel } from './about-page';

const source = {
  id: 's',
  name: 'Питомник (YouTube)',
  type: 'youtube_channel',
  url: 'https://www.youtube.com/@x',
  attribution_text: 'Неофіційна добірка',
  collected_at: '2026-11-17',
};

const open = async (url: string, sources: () => ReturnType<Api['sources']>) => {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'about', component: AboutPage }]),
      { provide: Api, useValue: { sources } },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url, AboutPage);
  await harness.fixture.whenStable();
  return harness.routeNativeElement as HTMLElement;
};

describe('AboutPage', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('renders the sources from the table with link, attribution and collection date', async () => {
    const el = await open('/about', () => of([source]));
    expect(el.querySelector('[data-testid="sources"] h3 a')?.getAttribute('href')).toBe(
      'https://www.youtube.com/@x',
    );
    expect(el.textContent).toContain('Неофіційна добірка');
    expect(el.textContent).toContain('17.11.2026');
  });

  it('keeps the correction/removal contact section (the only takedown channel)', async () => {
    // ?report= is kept ON PURPOSE: the old card link sent it; the page must ignore it now (no record-id notice).
    const el = await open('/about?report=382', () => of([source]));
    expect(el.querySelector('#contact')?.textContent).toContain('Виправлення та вилучення');
    expect(el.textContent).not.toContain('запис №');
  });

  it('shows the friendly message when sources cannot be loaded', async () => {
    const el = await open('/about', () => throwError(() => new DbUnavailableError()));
    expect(el.textContent).toContain('База тимчасово недоступна');
  });

  it('formats the collection date', () => {
    expect(collectedLabel('2026-11-17T10:00:00Z')).toBe('17.11.2026');
    expect(collectedLabel(null)).toBe('');
  });
});
