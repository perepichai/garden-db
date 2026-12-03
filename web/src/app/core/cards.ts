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
  isSummary: boolean;
  segments: Segment[];
  tags: string[];
  href: string | null;
}

export function typeLabel(t: string): string {
  return t === 'answer' ? 'Відповідь автора' : t === 'transcript' ? 'Фрагмент відео' : t;
}

export function clock(sec: number | null): string {
  if (sec === null) return '';
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** `2026-03-01` -> `03.2026` (with ≈ when the month is approximate). */
export function dateLabel(d: string | null, approx: boolean): string {
  if (!d) return '';
  const [y, m] = d.split('-');
  return `${approx ? '≈' : ''}${m}.${y}`;
}

export function toCard(r: SearchRow): Card {
  return {
    id: r.id,
    source: r.source_name,
    kind: typeLabel(r.doc_type),
    date: dateLabel(r.doc_date, r.date_approx),
    title: r.media_title,
    time: clock(r.timestamp_start),
    isSummary: r.snippet_kind === 'summary',
    segments: toSegments(r.snippet),
    tags: [...r.varieties, ...r.rootstocks],
    href: safeHttpsUrl(r.url),
  };
}
