// The public search gate. It is the ONLY public entry to search: the database RPCs are closed to anon/authenticated and
// are called here with the service role, with arguments BUILT on the server from validated fields (the client's JSON is
// never forwarded, and the privileged `options` argument is never passed).
//
// Request:  POST { action: 'search', q, filters?, limit?, facets? }  |  { action: 'health' }
// Response: { rows, facets?, vectors: 'cache'|'fresh'|'none', degraded: boolean }
//           degraded = the query vector could not be used (budget spent, per-user cap, provider trouble): the results
//           come from full-text + trigram only and the UI shows a note.
// Logging: only event codes and counts. Never the query, the address, a key or a request body.
import { aiConfig } from '../_shared/ai.config.ts';
import { gateConfig } from '../_shared/gate.config.ts';
import { clientSubject, corsHeaders, hmacHex, normalizeQuery, normalizeVector, parseRequest } from '../_shared/gate.ts';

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

class Unavailable extends Error {}

const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

export const createHandler = (deps: Deps) => {
  const { env } = deps;
  const rpc = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const headers: Record<string, string> = { apikey: env.serviceKey, 'content-type': 'application/json' };
    if (env.serviceKey.startsWith('eyJ')) headers.authorization = `Bearer ${env.serviceKey}`; // legacy JWT keys only
    let res: Response;
    try {
      res = await deps.fetch(`${env.supabaseUrl}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(gateConfig.request.backendTimeoutMs),
      });
    } catch {
      throw new Unavailable();
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Unavailable();
    }
    return res.json();
  };

  /** The provider call for ONE query vector. Returns the vector, or a failure kind. */
  const embed = async (text: string): Promise<{ vec: number[] } | { fail: 'rate' | 'transient' }> => {
    const cfg = aiConfig.embedding;
    let res: Response;
    try {
      res = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:embedContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': env.geminiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ content: { parts: [{ text }] }, taskType: cfg.queryTask, outputDimensionality: cfg.dimensions }),
        signal: AbortSignal.timeout(gateConfig.embedding.requestTimeoutMs),
      });
    } catch {
      return { fail: 'transient' };
    }
    if (res.status === 429 || res.status === 401 || res.status === 403) {
      await res.body?.cancel();
      return { fail: 'rate' };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return { fail: 'transient' };
    }
    const j = (await res.json().catch(() => null)) as { embedding?: { values?: unknown } } | null;
    const vec = normalizeVector(j?.embedding?.values, cfg.dimensions);
    return vec ? { vec } : { fail: 'transient' };
  };

  /** Cache -> budget -> provider. Never throws: any trouble degrades to FTS + trigram. */
  const queryVector = async (
    key: string,
    display: string,
    user: string,
  ): Promise<{ vec: number[] | null; vectors: 'cache' | 'fresh' | 'none'; reason?: string }> => {
    const ecfg = gateConfig.embedding;
    let hash: string;
    try {
      hash = await hmacHex(env.hmacSecret, 'q:' + key);
      const cached = (await rpc('gate_embedding_get', { p_hash: hash })) as string | null;
      if (typeof cached === 'string') {
        const arr = JSON.parse(cached) as unknown;
        if (Array.isArray(arr) && arr.length === aiConfig.embedding.dimensions) return { vec: arr as number[], vectors: 'cache' };
      }
    } catch {
      return { vec: null, vectors: 'none', reason: 'unavailable' };
    }
    let status: unknown;
    try {
      status = await rpc('gate_embedding_reserve', {
        p_user: user,
        p_user_day_limit: ecfg.budget.userPerDay,
        p_minute_limit: ecfg.budget.searchPerMinute,
        p_search_day_limit: ecfg.budget.dailyTotal - ecfg.budget.askReserved,
        p_total_day_limit: ecfg.budget.dailyTotal,
      });
    } catch {
      return { vec: null, vectors: 'none', reason: 'unavailable' };
    }
    if (status !== 'ok') return { vec: null, vectors: 'none', reason: String(status) };

    const out = await embed(display);
    if ('fail' in out) {
      try {
        if (out.fail === 'rate') await rpc('gate_embedding_breaker_trip', { p_seconds: ecfg.breakerSeconds });
        else await rpc('gate_embedding_release', { p_user: user });
      } catch {
        /* the next request will find out */
      }
      return { vec: null, vectors: 'none', reason: out.fail === 'rate' ? 'provider_limit' : 'provider_error' };
    }
    try {
      await rpc('gate_embedding_store', { p_hash: hash, p_embedding: out.vec, p_ttl_seconds: ecfg.cache.ttlSeconds, p_max_rows: ecfg.cache.maxRows });
    } catch {
      /* a failed cache write only costs a later re-embedding */
    }
    return { vec: out.vec, vectors: 'fresh' };
  };

  return async (req: Request): Promise<Response> => {
    const started = Date.now();
    const origin = req.headers.get('origin');
    const allowed = [...gateConfig.allowedOrigins, ...env.extraOrigins];
    const cors = corsHeaders(origin, allowed);
    if (origin && !allowed.includes(origin)) return json(403, { error: 'forbidden' }, cors);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, { ...cors, allow: 'POST, OPTIONS' });
    if (!env.supabaseUrl || !env.serviceKey || !env.hmacSecret) {
      deps.log({ ev: 'misconfigured' });
      return json(503, { error: 'unavailable' }, cors);
    }

    // body: size-capped before parsing
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > gateConfig.request.maxBodyBytes) return json(413, { error: 'too_large' }, cors);
    const text = await req.text().catch(() => null);
    if (text === null || new TextEncoder().encode(text).length > gateConfig.request.maxBodyBytes) return json(413, { error: 'too_large' }, cors);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json(400, { error: 'bad_request' }, cors);
    }
    const parsed = parseRequest(body);
    if (!parsed.ok) return json(400, { error: parsed.error }, cors);
    const r = parsed.value;

    // who is asking: keyed hash of the client address; the raw address is never stored or logged
    const subjectRaw = clientSubject(req.headers);
    const known = subjectRaw !== null;
    const user = known ? (await hmacHex(env.hmacSecret, 'ip:' + subjectRaw)).slice(0, 32) : 'no-ip';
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
      const v = await queryVector(norm.key, norm.display, user);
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
