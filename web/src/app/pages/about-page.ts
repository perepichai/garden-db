import { Component, computed, inject, resource } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { Api } from '../core/api';
import { appConfig } from '../core/config';
import { safeHttpsUrl } from '../core/highlight';

@Component({
  selector: 'gdb-about-page',
  templateUrl: './about-page.html',
})
export class AboutPage {
  private readonly api = inject(Api);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  protected readonly sources = resource({
    loader: ({ abortSignal }) => this.api.sources(abortSignal),
  });
  protected readonly contact = appConfig.takedownContact;
  protected readonly link = safeHttpsUrl;

  /** Record id passed from a result card ("Повідомити про проблему"): digits only. */
  protected readonly reportId = computed(() => {
    const v = this.params().get('report') ?? '';
    return /^\d{1,9}$/.test(v) ? v : '';
  });

  protected collected(d: string | null): string {
    if (!d) return '';
    const [y, m, day] = d.slice(0, 10).split('-');
    return `${day}.${m}.${y}`;
  }
}
