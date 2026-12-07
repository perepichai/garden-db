// Edge Function `ask` («Запитати AI», CLAUDE.md «Agentic UI v1»): gate, daily quota, retrieval, one model call
// (providers: ai.config.ts), server-side validation, ai_log.
//
// Request:  POST { question }                      (<= 4 KB, question 1..500 characters)
// Response: AskResponse (shared ui-catalog schema) with status ok | not_found | user_limit_reached |
//           global_limit_reached | ai_unavailable (retrieval or every provider failed) and the quota state. The
//           reservation is not refunded. Errors before a reservation: 400 / 403 / 405 / 413 / 503 { error }.
// Time: one deadline for everything up to the answer, then a short one for ai_log (ai.config.ts → ask).
// Logging: only event codes and counts. Never the question, the address, a key or a request body. (ai_log in the
// database keeps the question, with contact details removed, and the reason code of each failed provider attempt.)
import { aiConfig } from '../_shared/ai.config.ts';
import { Unavailable, clientUser, json, openRequest, serviceRpc, serviceSelect, withDeadline } from '../_shared/edge.ts';
import { askResponseSchema, type AskResponse } from '../_shared/ui-catalog/schemas.ts';
import { generate, type Generated, type Keys } from './generate.ts';
import { parseQuestion } from './parse.ts';
import { reserveQuestion, type Reservation } from './quota.ts';
import { retrieve, type AskDeps } from './retrieval.ts';
import { scrubForLog } from './text.ts';

const LIMITED = { user_limit: 'user_limit_reached', global_limit: 'global_limit_reached' } as const;

type Answer = Omit<AskResponse, 'quota'>;
interface Outcome {
  answer: Answer;
  counts?: Record<string, unknown>; // for the log: codes and numbers only
}
const noAnswer = (status: 'user_limit_reached' | 'global_limit_reached' | 'ai_unavailable'): Outcome => ({
  answer: { status, claims: [], blocks: [], sources: [] },
});

export const createHandler = (deps: AskDeps, limits: { deadlineMs: number; logTimeoutMs: number } = aiConfig.ask) => {
  const keys: Keys = { gemini: deps.env.geminiKey, groq: deps.env.groqKey };

  const failure = (e: unknown, started: number): void =>
    deps.log({ ev: 'error', kind: e instanceof Unavailable ? 'backend' : 'internal', ms: Date.now() - started });

  /** ai_log is a record, not a condition: a failure to write it changes nothing for the user. */
  const remember = async (
    question: string,
    provider: string,
    status: AskResponse['status'],
    sourceIds: number[],
    nameFlag: boolean,
    attempts: readonly string[], // reason codes of the failed provider attempts only («gemini:http:503»)
  ): Promise<void> => {
    try {
      // its own limit: the request's deadline may already be spent
      await serviceRpc(withDeadline(deps, limits.logTimeoutMs))('ask_log_add', {
        p_question: scrubForLog(question),
        p_source_ids: sourceIds,
        p_provider: provider,
        p_not_found: status === 'not_found',
        p_name_flag: nameFlag,
        p_attempts: attempts,
      });
    } catch (e) {
      deps.log({ ev: 'error', kind: e instanceof Unavailable ? 'ai_log' : 'internal' });
    }
  };

  /** After the reservation nothing is refunded, so any trouble still answers, with the quota state. */
  const answerTo = async (bounded: AskDeps, question: string, reservation: Reservation, started: number): Promise<Outcome> => {
    if (reservation.status !== 'ok') return noAnswer(LIMITED[reservation.status]);
    let attempts: string[] = []; // kept for the record even if the answer later breaks the contract
    try {
      const r = await retrieve(bounded, serviceRpc(bounded), serviceSelect(bounded), question);
      const counts = { vectors: r.vectors, context: r.context.length, disputes: r.disputes.length, hints: r.hints.length };
      // nothing retrieved: there is no evidence a model could answer from
      const out: Generated | { answer: null; attempts: string[] } =
        r.context.length === 0
          ? { answer: { status: 'not_found', claims: [], blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }], sources: [] }, nameFlag: false, provider: 'none', attempts: [] }
          : await generate(bounded.fetch, keys, r, question);
      attempts = out.attempts;
      if (out.answer === null) {
        await remember(question, 'none', 'ai_unavailable', [], false, attempts);
        return { ...noAnswer('ai_unavailable'), counts: { ...counts, attempts } };
      }
      // checked BEFORE it is logged as answered: an answer that breaks the contract becomes `ai_unavailable`
      askResponseSchema.parse({ ...out.answer, quota: reservation.quota });
      await remember(question, out.provider, out.answer.status, out.answer.sources.map((x) => x.id), out.nameFlag, attempts);
      return {
        answer: out.answer,
        counts: {
          ...counts,
          provider: out.provider,
          attempts: out.attempts,
          tokens: out.tokens,
          claims: out.answer.claims.length,
          sources: out.answer.sources.length,
          name_flag: out.nameFlag,
        },
      };
    } catch (e) {
      failure(e, started);
      await remember(question, 'none', 'ai_unavailable', [], false, attempts); // a counted question is recorded
      return noAnswer('ai_unavailable');
    }
  };

  return async (req: Request): Promise<Response> => {
    const started = Date.now();
    const bounded = withDeadline(deps, limits.deadlineMs);
    const opened = await openRequest(req, deps);
    if ('reply' in opened) return opened.reply;
    const { body, cors } = opened;
    const question = parseQuestion(body);
    if (question === null) return json(400, { error: 'bad_request' }, cors); // nothing is counted

    try {
      const { user, known } = await clientUser(req.headers, deps.env.hmacSecret);
      const reservation = await reserveQuestion(serviceRpc(bounded), user);
      const { answer, counts } = await answerTo(bounded, question, reservation, started);
      // the server validates what it sends with the same schema the client re-validates with
      const response = askResponseSchema.parse({ ...answer, quota: reservation.quota });
      deps.log({ ev: 'ask', status: response.status, ...counts, ip_known: known, ms: Date.now() - started });
      return json(200, response, cors);
    } catch (e) {
      failure(e, started);
      return json(503, { error: 'unavailable' }, cors);
    }
  };
};
