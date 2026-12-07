// Retrieval result -> validated answer: the enabled providers in order, each with its own context inside its own budget.
import { aiConfig, type ProviderConfig } from '../_shared/ai.config.ts';
import { finishAnswer, type Finished } from './answer.ts';
import { assemble, estimateTokens, type Assembled } from './context.ts';
import { SYSTEM_PROMPT, userMessage } from './prompt.ts';
import { providerSchema } from './provider-schema.ts';
import { callModel, type ModelReply, type ModelRequest } from './providers.ts';
import type { Retrieval } from './retrieval.ts';

export type Keys = Record<ProviderConfig['id'], string>;

/** The request for one provider: what is left of its input budget after the instructions goes to the sources. */
export const buildRequest = (r: Retrieval, question: string, p: ProviderConfig): { request: ModelRequest; context: Assembled; tokens: number } => {
  const frame = SYSTEM_PROMPT + JSON.stringify(providerSchema()) + userMessage(question, '', r.hints, r.disputes, new Map());
  const room = p.inputBudgetTokens - estimateTokens(frame, p.charsPerToken);
  const context = assemble(r.context, room, p.charsPerToken);
  const numberOf = new Map(context.entries.flatMap((e, i) => e.source_ids.map((id) => [id, i + 1] as const)));
  const disputes = r.disputes.filter((d) => d.document_ids.some((id) => numberOf.has(id)));
  const request = { system: SYSTEM_PROMPT, user: userMessage(question, context.text, r.hints, disputes, numberOf) };
  return { request, context, tokens: estimateTokens(request.system + JSON.stringify(providerSchema()) + request.user, p.charsPerToken) };
};

export interface Generated extends Finished {
  provider: ProviderConfig['id'] | 'none';
  attempts: string[]; // codes for the log: «gemini:rate»
  tokens?: { input: number | null; output: number | null; thinking: number | null };
}

export interface GenerateOptions {
  /** Date.now() value at which the request's deadline cuts every call: a retry is made only if it fits before it. */
  deadlineAt: number;
  enabled?: readonly ProviderConfig['id'][];
  sleep?: (ms: number) => Promise<void>;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A failure worth one retry: overloaded (5xx), rate-limited (429) or too slow (timeout). Not when the provider asks
 * for a longer pause than `ask.retry.maxRetryAfterMs`: a retry inside it would only fail again. Other 4xx and invalid
 * output are not retried.
 */
const retryable = (reply: Extract<ModelReply, { ok: false }>): boolean => {
  if ((reply.retryAfterMs ?? 0) > aiConfig.ask.retry.maxRetryAfterMs) return false;
  if (reply.reason === 'timeout') return true;
  return reply.status !== undefined && (reply.status === 429 || (reply.status >= 500 && reply.status <= 599));
};

/**
 * The same model again after `waitMs`, its timeout cut to what the deadline leaves after the pause; null = no room.
 * The pause is the configured backoff, or the provider's own Retry-After when it is longer (at most 3 s, see retryable).
 */
const retryOf = (p: ProviderConfig, deadlineAt: number, reply: Extract<ModelReply, { ok: false }>): { again: ProviderConfig; waitMs: number } | null => {
  const { backoffMs, minTimeoutMs } = aiConfig.ask.retry;
  const waitMs = Math.max(backoffMs, reply.retryAfterMs ?? 0);
  const left = deadlineAt - Date.now() - waitMs;
  if (left < minTimeoutMs) return null;
  return { again: { ...p, timeoutMs: Math.min(p.timeoutMs, left) }, waitMs };
};

/**
 * Null answer = every enabled provider failed (or none has a key): the caller answers `ai_unavailable`. Each provider
 * gets at most one retry (`ask.retry`); every failed attempt, the retry included, leaves one code in `attempts`.
 */
export const generate = async (
  fetcher: typeof fetch,
  keys: Keys,
  r: Retrieval,
  question: string,
  { deadlineAt, enabled = aiConfig.ask.providers, sleep = pause }: GenerateOptions,
): Promise<Generated | { answer: null; attempts: string[] }> => {
  if (!Number.isFinite(deadlineAt)) throw new Error('generate needs the request deadline');
  const attempts: string[] = [];
  const failed = (p: ProviderConfig, reply: Extract<ModelReply, { ok: false }>): void => {
    attempts.push(`${p.id}:${reply.reason}${reply.status ? `:${reply.status}` : ''}`);
  };
  for (const id of enabled) {
    const p = aiConfig.ask.models.find((m) => m.id === id);
    if (!p) throw new Error(`no settings for provider ${id}`);
    if (!keys[p.id]) continue;
    const { request, context } = buildRequest(r, question, p);
    if (context.entries.length === 0) continue;
    let reply = await callModel(fetcher, p, keys[p.id], request);
    if (!reply.ok && retryable(reply)) {
      failed(p, reply);
      const retry = retryOf(p, deadlineAt, reply);
      if (!retry) continue;
      await sleep(retry.waitMs);
      reply = await callModel(fetcher, retry.again, keys[p.id], request); // the same model, the same request
    }
    if (!reply.ok) {
      failed(p, reply);
      continue;
    }
    const finished = finishAnswer(reply.output, { entries: context.entries, disputes: r.disputes, synonyms: r.synonyms, question });
    return { ...finished, provider: p.id, attempts, tokens: reply.usage };
  }
  return { answer: null, attempts };
};
