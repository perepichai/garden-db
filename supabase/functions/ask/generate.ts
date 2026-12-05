// Retrieval result -> validated answer: the enabled providers in order, each with its own context inside its own budget.
import { aiConfig, type ProviderConfig } from '../_shared/ai.config.ts';
import { finishAnswer, type Finished } from './answer.ts';
import { assemble, estimateTokens, type Assembled } from './context.ts';
import { SYSTEM_PROMPT, userMessage } from './prompt.ts';
import { providerSchema } from './provider-schema.ts';
import { callModel, type ModelRequest } from './providers.ts';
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

/** Null answer = every enabled provider failed (or none has a key): the caller answers `ai_unavailable`. */
export const generate = async (
  fetcher: typeof fetch,
  keys: Keys,
  r: Retrieval,
  question: string,
  enabled: readonly ProviderConfig['id'][] = aiConfig.ask.providers,
): Promise<Generated | { answer: null; attempts: string[] }> => {
  const attempts: string[] = [];
  for (const id of enabled) {
    const p = aiConfig.ask.models.find((m) => m.id === id);
    if (!p) throw new Error(`no settings for provider ${id}`);
    if (!keys[p.id]) continue;
    const { request, context } = buildRequest(r, question, p);
    if (context.entries.length === 0) continue;
    const reply = await callModel(fetcher, p, keys[p.id], request);
    if (!reply.ok) {
      attempts.push(`${p.id}:${reply.reason}${reply.status ? `:${reply.status}` : ''}`);
      continue;
    }
    const finished = finishAnswer(reply.output, { entries: context.entries, disputes: r.disputes, synonyms: r.synonyms, question });
    return { ...finished, provider: p.id, attempts, tokens: reply.usage };
  }
  return { answer: null, attempts };
};
