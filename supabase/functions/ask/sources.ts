// A database record → SourceRef of the response. Built by the SERVER only. Pure.
import { catalogConfig as c } from '../_shared/ui-catalog/catalog.config.ts';
import { sourceRefSchema, type SourceRef } from '../_shared/ui-catalog/schemas.ts';
import { truncateSummary } from '../_shared/ui-catalog/validate.ts';
import type { ContextDoc } from './retrieval.ts';

/** Seconds → «m:ss» / «h:mm:ss»; null when there is no moment (or it does not fit the contract). */
export const moment = (seconds: number | null): string | null => {
  if (seconds === null || !Number.isInteger(seconds) || seconds < 0 || seconds >= 24 * 3600) return null;
  const two = (n: number): string => String(n).padStart(2, '0');
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  return h > 0 ? `${h}:${two(m)}:${two(seconds % 60)}` : `${m}:${two(seconds % 60)}`;
};

const name = (s: string | null): string | null => {
  const t = (s ?? '').trim();
  return t === '' ? null : t.slice(0, c.maxTextChars).trim();
};

/**
 * The «коротко» of a record exactly as the site shows it (search snippet and «Звідки це»): the summary prefix of
 * `catalogConfig.summaryChars`. It is ALSO all the model gets of the record (#37), so every claim can be checked on the
 * site. Null = an empty summary.
 */
export const shownSummary = (d: Pick<ContextDoc, 'key_facts'>): string | null =>
  (d.key_facts ?? '').trim() === '' ? null : truncateSummary(d.key_facts);

/**
 * Null when the record cannot be a source (no https link, or a field outside the contract): nothing may cite it.
 * The summary is the same cut as the search snippet; an empty one is a valid state.
 */
export const toSourceRef = (d: ContextDoc): SourceRef | null => {
  const summary = shownSummary(d);
  const parsed = sourceRefSchema.safeParse({
    id: d.id,
    source_name: name(d.source_name),
    doc_type: d.doc_type,
    url: d.url,
    date: d.date,
    date_approx: d.date_approx,
    media_title: name(d.media_title),
    time: moment(d.timestamp_start),
    summary,
  });
  return parsed.success ? parsed.data : null;
};
