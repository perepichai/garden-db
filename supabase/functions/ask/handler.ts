// Edge Function `ask` («Запитати AI», CLAUDE.md «Agentic UI v1»). So far (PR 10): the gate, the daily quota, retrieval
// and the response contract. There is NO LLM yet: a question that gets a reservation answers `not_found`, with the
// records found for it in `sources`. The reservation is real and is not refunded.
//
// Request:  POST { question }                      (<= 4 KB, question 1..500 characters)
// Response: AskResponse (shared ui-catalog schema) with status not_found | user_limit_reached | global_limit_reached |
//           ai_unavailable (retrieval failed after the reservation) and the quota state.
//           Errors before a reservation: 400 / 403 / 405 / 413 / 503 { error }.
// Logging: only event codes and counts. Never the question, the address, a key or a request body.
import { Unavailable, clientUser, json, openRequest, serviceRpc, serviceSelect } from '../_shared/edge.ts';
import type { VectorDeps } from '../_shared/query-vector.ts';
import { askResponseSchema, type AskResponse } from '../_shared/ui-catalog/schemas.ts';
import { parseQuestion } from './parse.ts';
import { reserveQuestion, type Reservation } from './quota.ts';
import { retrieve } from './retrieval.ts';

const LIMITED = { user_limit: 'user_limit_reached', global_limit: 'global_limit_reached' } as const;

type Answer = Omit<AskResponse, 'quota'>;
interface Outcome {
  answer: Answer;
  counts?: Record<string, unknown>; // for the log: codes and numbers only
}
const noAnswer = (status: 'user_limit_reached' | 'global_limit_reached' | 'ai_unavailable'): Outcome => ({
  answer: { status, claims: [], blocks: [], sources: [] },
});

export const createHandler = (deps: VectorDeps) => {
  const rpc = serviceRpc(deps);
  const select = serviceSelect(deps);

  const failure = (e: unknown, started: number): void =>
    deps.log({ ev: 'error', kind: e instanceof Unavailable ? 'backend' : 'internal', ms: Date.now() - started });

  /** After the reservation nothing is refunded, so any trouble still answers, with the quota state. */
  const answerTo = async (question: string, reservation: Reservation, started: number): Promise<Outcome> => {
    if (reservation.status !== 'ok') return noAnswer(LIMITED[reservation.status]);
    try {
      const r = await retrieve(deps, rpc, select, question);
      return {
        // PR 11: the model answers from r.context / r.disputes / r.hints
        answer: { status: 'not_found', claims: [], blocks: [{ view: 'not_found', props: { reason: 'insufficient' } }], sources: r.sources },
        counts: { vectors: r.vectors, sources: r.sources.length, context: r.context.length, disputes: r.disputes.length, hints: r.hints.length },
      };
    } catch (e) {
      failure(e, started);
      return noAnswer('ai_unavailable');
    }
  };

  return async (req: Request): Promise<Response> => {
    const started = Date.now();
    const opened = await openRequest(req, deps);
    if ('reply' in opened) return opened.reply;
    const { body, cors } = opened;
    const question = parseQuestion(body);
    if (question === null) return json(400, { error: 'bad_request' }, cors); // nothing is counted

    try {
      const { user, known } = await clientUser(req.headers, deps.env.hmacSecret);
      const reservation = await reserveQuestion(rpc, user);
      const { answer, counts } = await answerTo(question, reservation, started);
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
