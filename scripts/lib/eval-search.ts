// How the search eval reaches the database: `search_documents` with the service role, with the SAME server-built
// arguments as the `search` gate (never `options`), but not through the gate itself, so an eval run spends no gate quota
// and meets no rate limit. Nothing here ever puts the key, a request body or the project URL into a message.
import { serviceRpc } from '../../supabase/functions/_shared/edge.ts';
import { queryText } from '../../supabase/functions/_shared/gate.ts';

export const SERVICE_KEY_VAR = 'SUPABASE_SERVICE_ROLE_KEY';

/** A key that can travel in a header. Anything else would be echoed back by the runtime's own «invalid header» error. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

export const serviceKeyFrom = (env: Record<string, string | undefined>): string => {
  const key = env[SERVICE_KEY_VAR]?.trim();
  if (!key) throw new Error(`${SERVICE_KEY_VAR} is missing: add the project's secret (service_role) key to the local .env (see .env.example)`);
  if (!HEADER_SAFE.test(key)) throw new Error(`${SERVICE_KEY_VAR} contains spaces or non-ASCII characters: copy the key again`);
  if (key.startsWith('sb_publishable_')) throw new Error(`${SERVICE_KEY_VAR} holds the publishable key; the eval needs the secret (service_role) key`);
  return key;
};

/** The key is only ever sent to a Supabase project over https, or to a local stack. */
export const checkedUrl = (raw: string): string => {
  const u = URL.canParse(raw) ? new URL(raw) : null;
  const local = u?.hostname === 'localhost' || u?.hostname === '127.0.0.1';
  if (!u || !(local || (u.protocol === 'https:' && u.hostname.endsWith('.supabase.co')))) throw new Error('SUPABASE_URL must be an https://….supabase.co address or a local one');
  return u.origin;
};

export const createSearch = (o: { url: string; key: string; limit: number; fetch: typeof fetch }) => {
  let status: number | null = null;
  const rpc = serviceRpc({
    env: { supabaseUrl: checkedUrl(o.url), serviceKey: o.key, hmacSecret: '', extraOrigins: [] },
    fetch: async (input, init) => {
      status = null;
      const res = await o.fetch(input, init);
      status = res.status;
      return res;
    },
    log: () => {},
  });
  return async (q: string, vec: number[] | null): Promise<string[]> => {
    const text = queryText(q);
    if (text === null) throw new Error(`${q}: not a query the search gate would accept`);
    let rows: unknown;
    try {
      rows = await rpc('search_documents', { query_text: text, query_embedding: vec, filters: {}, result_limit: o.limit });
    } catch {
      throw new Error(`${q}: search_documents failed (${status === null ? 'no answer from the database' : `HTTP ${status}`})`);
    }
    if (!Array.isArray(rows) || rows.some((r) => typeof r?.source_doc_id !== 'string')) throw new Error(`${q}: search_documents returned an unexpected shape`);
    return rows.map((r) => r.source_doc_id as string);
  };
};
