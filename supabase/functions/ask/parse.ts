// The request of `ask`: { question }. Pure; unknown fields are dropped, never forwarded.
import { gateConfig } from '../_shared/gate.config.ts';
import { normalizeQuery } from '../_shared/gate.ts';

/** The normalized question, or null when the body is not a valid request. Same cap as the search query. */
export const parseQuestion = (body: unknown): string | null => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const q = (body as Record<string, unknown>).question;
  if (typeof q !== 'string') return null;
  const display = normalizeQuery(q).display;
  return display.length > 0 && display.length <= gateConfig.request.maxQueryChars ? display : null;
};
