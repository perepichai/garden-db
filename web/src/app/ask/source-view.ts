import type { SourceRef } from '@ui-catalog/schemas';
import { summaryText } from '@ui-catalog/validate';
import { dateLabel, typeLabel } from '../core/cards';
import { safeHttpsUrl } from '../core/highlight';

/** One row of «Звідки це», computed once per source (the template does no work of its own). */
export interface SourceView {
  id: number;
  title: string | null;
  /** «Matsenko · Фрагмент відео · ≈03.2024» */
  meta: string;
  /** null = no summary (a valid state): no «Коротко:» label at all. */
  summary: string | null;
  href: string | null;
  /** «Дивитися з 12:34» for a video moment, else the source-neutral «Відкрити оригінал ↗». */
  linkText: string;
}

/** `2024-03-01` → «03.2024» like the search cards; an already formatted value is kept. ≈ for an approximate month. */
export const sourceDate = (s: SourceRef): string => {
  if (!s.date) return '';
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s.date)) return dateLabel(s.date, s.date_approx);
  return `${s.date_approx ? '≈' : ''}${s.date}`;
};

export const toSourceView = (s: SourceRef): SourceView => ({
  id: s.id,
  title: s.media_title,
  meta: [s.source_name, typeLabel(s.doc_type), sourceDate(s)].filter(Boolean).join(' · '),
  summary: summaryText(s),
  href: safeHttpsUrl(s.url),
  linkText: s.time ? `Дивитися з ${s.time}` : 'Відкрити оригінал ↗',
});
