// The request of `ask`: { question }. Pure; unknown fields are dropped, never forwarded.
import { queryText } from '../_shared/gate.ts';

/** The normalized question, or null when the body is not a valid request. Same rule and cap as the search query. */
export const parseQuestion = (body: unknown): string | null =>
  typeof body !== 'object' || body === null || Array.isArray(body) ? null : queryText((body as Record<string, unknown>).question);
