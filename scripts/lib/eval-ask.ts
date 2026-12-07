// The manual check of AI answers (eval/ask-queries.json) against the DEPLOYED `ask`: every question is a real request
// that is counted against the daily quota and may call the model. Pure: the network call is injected.
import { isDeepStrictEqual } from 'node:util';
import { VIEWS, type AskResponse, type View } from '../../supabase/functions/_shared/ui-catalog/schemas.ts';
import { parseAskResponse } from '../../supabase/functions/_shared/ui-catalog/validate.ts';

export const INTENTS = ['answer', 'variety', 'compare', 'list', 'timing', 'not_found'] as const;

export interface AskQuery {
  id: string;
  intent: (typeof INTENTS)[number];
  question: string;
  expect: { status: 'ok'; views: View[] } | { status: 'not_found'; reason: string };
  timing?: boolean;
  /** The sources are known to disagree: a disputes block is expected. */
  conflict?: boolean;
  /** A settled dispute: expected as a clarification, not as an open conflict. */
  clarified?: number;
}

export interface Verdict {
  failures: string[]; // the contract or a Stage 6 rule is broken
  warnings: string[]; // the model or the data did something else than expected: for a person to judge
}

const MARKUP = /https?:\/\/|www\.|<\/?[a-z][^>]*>|\]\(/i;

/** Judges one reply body of `ask` (a 200 reply, already parsed JSON). */
export const judge = (q: AskQuery, body: unknown): Verdict & { response: AskResponse | null } => {
  const failures: string[] = [];
  const warnings: string[] = [];
  const r = parseAskResponse(body);
  if (!r) return { failures: ['the reply is not an AskResponse'], warnings, response: null };
  if (!isDeepStrictEqual(r, body)) failures.push('the site’s validator would change the reply');
  if (r.status !== 'ok' && r.status !== 'not_found') return { failures: [...failures, `no answer: ${r.status}`], warnings, response: r };

  // the schema already guarantees: every claim cites at least one listed source, and every source link is https
  if (r.claims.some((c) => MARKUP.test(`${c.text} ${c.qualifier ?? ''}`))) failures.push('a claim carries a link or markup');
  const views = r.blocks.map((b) => b.view);
  if (q.expect.status === 'not_found') {
    if (r.status !== 'not_found') failures.push(`off-topic question was answered (${views.join(', ')})`);
  } else if (r.status !== 'ok') {
    warnings.push('not_found for a question the base should cover');
  } else {
    const wanted = q.expect.views;
    if (!views.some((v) => wanted.includes(v))) warnings.push(`blocks ${views.join(', ')}; expected ${wanted.join(' or ')}`);
    if (q.timing && !r.blocks.some((b) => b.view === 'answer' && b.props.emphasis === 'timing')) warnings.push('no timing emphasis');
    if (q.conflict && !views.includes('disputes')) warnings.push('no disputes block although sources are known to differ');
    if (q.clarified !== undefined) {
      if (!r.clarifications?.some((x) => x.dispute_id === q.clarified)) warnings.push(`no clarification of dispute ${q.clarified}`);
      if (views.includes('disputes')) warnings.push('a settled question is shown with a disputes block (check it is not worded as open)');
    }
  }
  return { failures, warnings, response: r };
};

/** The question set, or an error naming what is wrong with it. */
export const readQueries = (file: unknown): AskQuery[] => {
  const list = (file as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list) || list.length === 0) throw new Error('no questions');
  const seen = new Set<string>();
  for (const q of list as AskQuery[]) {
    const bad =
      typeof q.id !== 'string' || seen.has(q.id) ||
      !INTENTS.includes(q.intent) ||
      typeof q.question !== 'string' || !q.question.trim() ||
      !(q.expect?.status === 'not_found' || (q.expect?.status === 'ok' && q.expect.views?.length && q.expect.views.every((v) => VIEWS.includes(v))));
    if (bad) throw new Error(`bad question: ${JSON.stringify(q.id)}`);
    seen.add(q.id);
  }
  return list as AskQuery[];
};

export interface Result extends Verdict {
  id: string;
  intent: string;
  status: string;
  views: string[];
  claims: number;
  remaining: number | null;
  body: unknown;
}

/** Sends one question; resolves with the HTTP status and the parsed body (null when it is not JSON). */
export type Send = (question: string) => Promise<{ http: number; body: unknown }>;

/**
 * Asks in order and STOPS as soon as going on would only waste quota: an HTTP error, a reached limit, or two
 * `ai_unavailable` in a row.
 */
export const runQueries = async (queries: readonly AskQuery[], send: Send, onResult: (r: Result) => void = () => {}): Promise<{ results: Result[]; stopped: string | null }> => {
  const results: Result[] = [];
  let unavailable = 0;
  for (const q of queries) {
    let reply: { http: number; body: unknown };
    try {
      reply = await send(q.question);
    } catch (e) {
      return { results, stopped: `${q.id}: no reply (${(e as Error).name})` };
    }
    if (reply.http !== 200) return { results, stopped: `${q.id}: HTTP ${reply.http}` };
    const { failures, warnings, response } = judge(q, reply.body);
    const result: Result = {
      id: q.id,
      intent: q.intent,
      status: response?.status ?? 'invalid',
      views: response?.blocks.map((b) => b.view) ?? [],
      claims: response?.claims.length ?? 0,
      remaining: response?.quota.user_remaining ?? null,
      failures,
      warnings,
      body: reply.body,
    };
    results.push(result);
    onResult(result);
    if (!response) return { results, stopped: `${q.id}: unreadable reply` };
    if (response.status === 'user_limit_reached' || response.status === 'global_limit_reached') return { results, stopped: `${q.id}: ${response.status}` };
    unavailable = response.status === 'ai_unavailable' ? unavailable + 1 : 0;
    if (unavailable >= 2) return { results, stopped: `${q.id}: ai_unavailable twice in a row` };
  }
  return { results, stopped: null };
};
