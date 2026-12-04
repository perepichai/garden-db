// The public search gate. It is the ONLY public entry to search: the database RPCs are closed to anon/authenticated and
// are called here with the service role, with arguments BUILT on the server from validated fields (the client's JSON is
// never forwarded, and the privileged `options` argument is never passed).
//
// Request:  POST { action: 'search', q, filters?, limit?, facets? }  |  { action: 'health' }
// Response: { rows, facets?, vectors: 'cache'|'fresh'|'none', degraded: boolean }
//           degraded = the query vector could not be used (budget spent, per-user cap, provider trouble): the results
//           come from full-text + trigram only and the UI shows a note.
// Logging: only event codes and counts. Never the query, the address, a key or a request body.
import { Unavailable, clientUser, json, openRequest, serviceRpc } from '../_shared/edge.ts';
import { gateConfig } from '../_shared/gate.config.ts';
import { normalizeQuery, parseRequest } from '../_shared/gate.ts';
import { queryVector, type EmbeddingBudget } from '../_shared/query-vector.ts';

export interface Env {
  supabaseUrl: string;
  serviceKey: string;
  hmacSecret: string;
  geminiKey: string;
  extraOrigins: string[];
}

export interface Deps {
  env: Env;
  fetch: typeof fetch;
  log: (event: Record<string, unknown>) => void;
}

export const createHandler = (deps: Deps) => {
  const { env } = deps;
  const rpc = serviceRpc(deps);

  /** The budget of `search`: per user, per minute and per day, leaving the share reserved for «Запитати AI». */
  const budget = (user: string): EmbeddingBudget => {
    const b = gateConfig.embedding.budget;
    return {
      reserve: () =>
        rpc('gate_embedding_reserve', {
          p_user: user,
          p_user_day_limit: b.userPerDay,
          p_minute_limit: b.searchPerMinute,
          p_search_day_limit: b.dailyTotal - b.askReserved,
          p_total_day_limit: b.dailyTotal,
        }),
      release: () => rpc('gate_embedding_release', { p_user: user }),
    };
  };

  return async (req: Request): Promise<Response> => {
    const started = Date.now();
    const opened = await openRequest(req, deps);
    if ('reply' in opened) return opened.reply;
    const { body, cors } = opened;
    const parsed = parseRequest(body);
    if (!parsed.ok) return json(400, { error: parsed.error }, cors);
    const r = parsed.value;

    const { user, known } = await clientUser(req.headers, env.hmacSecret);
    const limits = known ? gateConfig.rateLimit : gateConfig.rateLimit.noIp;

    try {
      const okMinute = (await rpc('gate_take', { p_bucket: 'req_min', p_subject: user, p_window_seconds: 60, p_limit: limits.perMinute })) === true;
      const okDay = okMinute && (await rpc('gate_take', { p_bucket: 'req_day', p_subject: user, p_window_seconds: 86400, p_limit: limits.perDay })) === true;
      if (!okMinute || !okDay) {
        deps.log({ ev: 'rate_limited', window: okMinute ? 'day' : 'minute', ip_known: known });
        return json(429, { error: 'rate_limited', retry_after: okMinute ? 3600 : 60 }, { ...cors, 'retry-after': okMinute ? '3600' : '60' });
      }

      if (r.action === 'health') {
        await rpc('gate_take', { p_bucket: 'health', p_subject: user, p_window_seconds: 60, p_limit: 1000000 }); // touches the database
        return json(200, { ok: true }, cors);
      }

      const norm = normalizeQuery(r.q);
      const v = await queryVector(deps, rpc, norm, budget(user));
      const common = { query_text: norm.display, query_embedding: v.vec, filters: r.filters };
      const [rows, facets] = await Promise.all([
        rpc('search_documents', { ...common, result_limit: r.limit }),
        r.facets ? rpc('search_facets', common) : Promise.resolve(undefined),
      ]);
      const degraded = v.vectors === 'none';
      deps.log({ ev: 'search', vectors: v.vectors, reason: v.reason, rows: Array.isArray(rows) ? rows.length : -1, ip_known: known, ms: Date.now() - started });
      return json(200, { rows, ...(facets === undefined ? {} : { facets }), vectors: v.vectors, degraded }, cors);
    } catch (e) {
      deps.log({ ev: 'error', kind: e instanceof Unavailable ? 'backend' : 'internal', ms: Date.now() - started });
      return json(503, { error: 'unavailable' }, cors);
    }
  };
};
