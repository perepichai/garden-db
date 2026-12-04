// Edge Function `ask` («Запитати AI», CLAUDE.md «Agentic UI v1»). SKELETON (PR 9): the gate, the daily quota and the
// response contract. There is no retrieval and no LLM yet: a question that gets a reservation answers `ai_unavailable`
// (the site then shows the fallback search). The reservation is real and is not refunded.
//
// Request:  POST { question }                      (<= 4 KB, question 1..500 characters)
// Response: AskResponse (shared ui-catalog schema) with status user_limit_reached | global_limit_reached | ai_unavailable
//           and the quota state. Errors: 400 / 403 / 405 / 413 / 503 { error }.
// Logging: only event codes and counts. Never the question, the address, a key or a request body.
import { Unavailable, clientUser, json, openRequest, serviceRpc, type GateDeps } from '../_shared/edge.ts';
import { askResponseSchema, type AskStatus } from '../_shared/ui-catalog/schemas.ts';
import { parseQuestion } from './parse.ts';
import { reserveQuestion, type Reservation } from './quota.ts';

const STATUS: Record<Reservation['status'], AskStatus> = {
  ok: 'ai_unavailable', // PR 10/11: retrieval and the model answer
  user_limit: 'user_limit_reached',
  global_limit: 'global_limit_reached',
};

export const createHandler = (deps: GateDeps) => {
  const rpc = serviceRpc(deps);

  return async (req: Request): Promise<Response> => {
    const started = Date.now();
    const opened = await openRequest(req, deps);
    if ('reply' in opened) return opened.reply;
    const { body, cors } = opened;
    if (parseQuestion(body) === null) return json(400, { error: 'bad_request' }, cors); // nothing is counted

    try {
      const { user, known } = await clientUser(req.headers, deps.env.hmacSecret);
      const reservation = await reserveQuestion(rpc, user);
      // the server validates what it sends with the same schema the client re-validates with
      const response = askResponseSchema.parse({
        status: STATUS[reservation.status],
        claims: [],
        blocks: [],
        sources: [],
        quota: reservation.quota,
      });
      deps.log({ ev: 'ask', status: response.status, ip_known: known, ms: Date.now() - started });
      return json(200, response, cors);
    } catch (e) {
      deps.log({ ev: 'error', kind: e instanceof Unavailable ? 'backend' : 'internal', ms: Date.now() - started });
      return json(503, { error: 'unavailable' }, cors);
    }
  };
};
