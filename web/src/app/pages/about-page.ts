import { Component, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { safeHttpsUrl } from '../core/highlight';
import { SourceRow } from '../core/search.model';

interface SourceView {
  id: string;
  name: string;
  href: string | null;
  attribution: string | null;
  collected: string;
}

/** `2026-11-17...` -> `17.11.2026`. */
export const collectedLabel = (d: string | null): string => {
  if (!d) return '';
  const [y, m, day] = d.slice(0, 10).split('-');
  return `${day}.${m}.${y}`;
};

@Component({
  selector: 'gdb-about-page',
  templateUrl: './about-page.html',
})
export class AboutPage {
  private readonly api = inject(Api);

  protected readonly sources = rxResource({ stream: () => this.api.sources() });
  protected readonly contact = appConfig.takedownContact;

  protected readonly sourceViews = computed<SourceView[]>(() =>
    this.sources.hasValue() ? this.sources.value().map(toView) : [],
  );
}

const toView = (s: SourceRow): SourceView => ({
  id: s.id,
  name: s.name,
  href: safeHttpsUrl(s.url),
  attribution: s.attribution_text,
  collected: collectedLabel(s.collected_at),
});
