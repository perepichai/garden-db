// What every public Edge Function does the same way (`search`, `ask`): JSON replies, the origin / method gate, the
// size-capped body, the hashed client identity and the service-role RPC call. Web APIs only (no Deno/Node imports),
// unit-tested under Node through the handlers.
import { gateConfig } from './gate.config.ts';
import { clientSubject, corsHeaders, hmacHex } from './gate.ts';

export class Unavailable extends Error {}

export const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

export interface GateEnv {
  supabaseUrl: string;
  serviceKey: string;
  hmacSecret: string;
  extraOrigins: string[];
}

export interface GateDeps {
  env: GateEnv;
  fetch: typeof fetch;
  log: (event: Record<string, unknown>) => void;
}

/** One PostgREST call with the service role. Any failure is `Unavailable`; backend details never travel further. */
const serviceCall = async (deps: GateDeps, path: string, init: { method: 'GET' | 'POST'; body?: string }): Promise<unknown> => {
  const { supabaseUrl, serviceKey } = deps.env;
  const headers: Record<string, string> = { apikey: serviceKey, 'content-type': 'application/json' };
  if (serviceKey.startsWith('eyJ')) headers.authorization = `Bearer ${serviceKey}`; // legacy JWT keys only
  let res: Response;
  try {
    res = await deps.fetch(`${supabaseUrl}/rest/v1/${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(gateConfig.request.backendTimeoutMs),
    });
  } catch {
    throw new Unavailable();
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Unavailable();
  }
  if (res.status === 204) return null; // a `returns void` function
  try {
    return await res.json();
  } catch {
    throw new Unavailable();
  }
};

/**
 * The same dependencies, with every call made through them cut off `ms` from now (on top of the call's own limit). A
 * call cut this way fails like a timeout.
 */
export const withDeadline = <D extends GateDeps>(deps: D, ms: number): D => {
  const deadline = AbortSignal.timeout(ms);
  const fetch: typeof globalThis.fetch = (url, init) =>
    deps.fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  return { ...deps, fetch };
};

/** A database function. Arguments are built by the server from validated values. */
export const serviceRpc =
  (deps: GateDeps) =>
  (name: string, args: Record<string, unknown>): Promise<unknown> =>
    serviceCall(deps, `rpc/${name}`, { method: 'POST', body: JSON.stringify(args) });

/** A table read; `query` is built by the server from constants only, never from request data. */
export const serviceSelect =
  (deps: GateDeps) =>
  (query: string): Promise<unknown> =>
    serviceCall(deps, query, { method: 'GET' });

/**
 * An ALLOWED_ORIGINS entry as a browser sends it: «https://host[:port]», so a pasted site address with a path or a
 * final slash still matches. Null (and nothing allowed by it) for anything that is not an https address.
 */
const originOf = (entry: string): string | null => {
  try {
    const u = new URL(entry);
    return u.protocol === 'https:' && !u.hostname.includes('*') ? u.origin : null;
  } catch {
    return null;
  }
};

/**
 * Origin, preflight, method, configuration and the body (size-capped BEFORE parsing). Either the reply to send at once
 * or the parsed JSON plus the CORS headers for the later reply.
 */
export const openRequest = async (
  req: Request,
  deps: GateDeps,
): Promise<{ reply: Response } | { body: unknown; cors: Record<string, string> }> => {
  const { env } = deps;
  const origin = req.headers.get('origin');
  const extra = env.extraOrigins.map(originOf);
  if (extra.includes(null)) deps.log({ ev: 'bad_allowed_origin' });
  const allowed = [...gateConfig.allowedOrigins, ...extra.filter((o) => o !== null)];
  const cors = corsHeaders(origin, allowed);
  if (origin && !allowed.includes(origin)) return { reply: json(403, { error: 'forbidden' }, cors) };
  if (req.method === 'OPTIONS') return { reply: new Response(null, { status: 204, headers: cors }) };
  if (req.method !== 'POST') return { reply: json(405, { error: 'method_not_allowed' }, { ...cors, allow: 'POST, OPTIONS' }) };
  if (!env.supabaseUrl || !env.serviceKey || !env.hmacSecret) {
    deps.log({ ev: 'misconfigured' });
    return { reply: json(503, { error: 'unavailable' }, cors) };
  }

  const tooLarge = (): { reply: Response } => ({ reply: json(413, { error: 'too_large' }, cors) });
  if (Number(req.headers.get('content-length') ?? '0') > gateConfig.request.maxBodyBytes) return tooLarge();
  const text = await req.text().catch(() => null);
  if (text === null || new TextEncoder().encode(text).length > gateConfig.request.maxBodyBytes) return tooLarge();
  try {
    return { body: JSON.parse(text) as unknown, cors };
  } catch {
    return { reply: json(400, { error: 'bad_request' }, cors) };
  }
};

/**
 * Who is asking: a keyed hash of the client address (trusted header only; the raw address is never stored or logged).
 * No usable address: everybody shares ONE `no-ip` subject (fail closed).
 */
export const clientUser = async (headers: Headers, secret: string): Promise<{ user: string; known: boolean }> => {
  const subject = clientSubject(headers);
  if (subject === null) return { user: 'no-ip', known: false };
  return { user: (await hmacHex(secret, 'ip:' + subject)).slice(0, 32), known: true };
};
