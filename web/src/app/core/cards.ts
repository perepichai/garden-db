import { Segment, safeHttpsUrl, toSegments } from './highlight';
import { SearchRow } from './search.model';

/** Everything a result card shows, computed once per result (not on every change detection pass). */
export interface Card {
  id: number;
  source: string;
  kind: string;
  date: string;
  title: string | null;
  time: string;
  /** False for an empty summary: the card then shows no «коротко» line at all. */
  hasSummary: boolean;
  segments: Segment[];
  tags: string[];
  href: string | null;
}

export const typeLabel = (t: string): string =>
  t === 'answer' ? 'Відповідь автора' : t === 'transcript' ? 'Фрагмент відео' : t;

export const clock = (sec: number | null): string => {
  if (sec === null) return '';
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

/** `2026-03-01` -> `03.2026` (with ≈ when the month is approximate). */
export const dateLabel = (d: string | null, approx: boolean): string => {
  if (!d) return '';
  const [y, m] = d.split('-');
  return `${approx ? '≈' : ''}${m}.${y}`;
};

export const toCard = (r: SearchRow): Card => ({
  id: r.id,
  source: r.source_name,
  kind: typeLabel(r.doc_type),
  date: dateLabel(r.doc_date, r.date_approx),
  title: r.media_title,
  time: clock(r.timestamp_start),
  hasSummary: r.snippet.trim() !== '',
  segments: toSegments(r.snippet),
  tags: [...r.varieties, ...r.rootstocks],
  href: safeHttpsUrl(r.url),
});
