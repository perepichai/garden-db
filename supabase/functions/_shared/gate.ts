// Pure helpers of the search gate (no Deno/Node imports; Web APIs only), unit-tested under Node.
import { gateConfig } from './gate.config.ts';

export interface SearchRequest {
  action: 'search' | 'health';
  q: string;
  filters: Record<string, string[]>;
  limit: number;
  facets: boolean;
}

export type Parsed = { ok: true; value: SearchRequest } | { ok: false; error: string };

// Letters, digits, space and a few punctuation marks used by variety/rootstock names (ВСЛ-2, S1S4', Early Star, 1/2).
const FILTER_VALUE = /^[\p{L}\p{N} _.\-\/'’+()]+$/u;

/** NFKC, control characters removed, whitespace collapsed. `key` is the case-folded form used for the cache hash. */
export const normalizeQuery = (raw: string): { display: string; key: string } => {
  const display = raw
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ue000\ue001]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { display, key: display.toLowerCase() };
};

/**
 * The text of a search query / question from untrusted input: normalized, or null when it is not acceptable. The length
 * cap applies to what the user typed (trimmed: the same count as the field on the site). NFKC can lengthen the text
 * («…» → «...», «№» → «No»), so the normalized form has its own, wider bound.
 */
export const queryText = (raw: unknown): string | null => {
  const cfg = gateConfig.request;
  if (typeof raw !== 'string' || raw.trim().length > cfg.maxQueryChars) return null;
  const { display } = normalizeQuery(raw);
  return display.length > 0 && display.length <= cfg.maxNormalizedQueryChars ? display : null;
};

/** Builds the typed request from untrusted JSON. Unknown fields are dropped, never forwarded. */
export const parseRequest = (body: unknown): Parsed => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, error: 'bad_request' };
  const b = body as Record<string, unknown>;
  const cfg = gateConfig.request;
  if (b.action === 'health') return { ok: true, value: { action: 'health', q: '', filters: {}, limit: 1, facets: false } };
  if (b.action !== 'search') return { ok: false, error: 'bad_request' };
  const q = queryText(b.q);
  if (q === null) return { ok: false, error: 'bad_request' };

  const filters: Record<string, string[]> = {};
  if (b.filters !== undefined) {
    if (typeof b.filters !== 'object' || b.filters === null || Array.isArray(b.filters)) return { ok: false, error: 'bad_request' };
    for (const [key, val] of Object.entries(b.filters as Record<string, unknown>)) {
      if (!(cfg.filterKeys as readonly string[]).includes(key)) return { ok: false, error: 'bad_request' };
      if (!Array.isArray(val) || val.length > cfg.maxFilterValues) return { ok: false, error: 'bad_request' };
      for (const v of val) {
        if (typeof v !== 'string' || v.length === 0 || v.length > cfg.maxFilterValueChars || !FILTER_VALUE.test(v)) return { ok: false, error: 'bad_request' };
      }
      if (val.length) filters[key] = val as string[];
    }
  }

  let limit: number = cfg.defaultResults;
  if (b.limit !== undefined) {
    if (typeof b.limit !== 'number' || !Number.isInteger(b.limit) || b.limit < 1 || b.limit > cfg.maxResults) return { ok: false, error: 'bad_request' };
    limit = b.limit;
  }
  if (b.facets !== undefined && typeof b.facets !== 'boolean') return { ok: false, error: 'bad_request' };
  return { ok: true, value: { action: 'search', q, filters, limit, facets: b.facets !== false } };
};

// ------------------------------------------------------------------ client address

const V4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Expands an IPv6 text form to 8 hextets, or null when it is not valid IPv6. Zone ids and ports are rejected. */
const expandV6 = (ip: string): number[] | null => {
  if (!/^[0-9a-fA-F:.]+$/.test(ip) || ip.split('::').length > 2) return null;
  let tail: number[] = [];
  let s = ip;
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/); // embedded IPv4 (::ffff:1.2.3.4)
  if (m) {
    if (!V4.test(m[2])) return null;
    const p = m[2].split('.').map(Number);
    tail = [(p[0] << 8) | p[1], (p[2] << 8) | p[3]];
    s = m[1] + '0:0';
  }
  const [head, rest] = s.split('::');
  const h = head === '' ? [] : head.split(':');
  const r = rest === undefined ? [] : rest === '' ? [] : rest.split(':');
  const groups = rest === undefined ? h : [...h, ...Array(8 - h.length - r.length).fill('0'), ...r];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  const out = groups.map((g) => parseInt(g, 16));
  if (tail.length) {
    out[6] = tail[0];
    out[7] = tail[1];
  }
  return out;
};

/**
 * The privacy-preserving subject for a request: IPv4 as is, IPv6 reduced to its /64 prefix (one household/device range),
 * IPv4-mapped IPv6 treated as IPv4. Returns null when the header is absent or not an address.
 * ONLY the configured trusted header is read; X-Forwarded-For is deliberately ignored.
 */
export const clientSubject = (headers: Headers): string | null => {
  const raw = headers.get(gateConfig.clientIpHeader)?.trim();
  if (!raw || raw.length > 64) return null;
  if (V4.test(raw)) return 'v4:' + raw;
  const g = expandV6(raw);
  if (!g) return null;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `v4:${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  return 'v6:' + g.slice(0, 4).map((x) => x.toString(16)).join(':');
};

// ------------------------------------------------------------------ hashing and vectors

const enc = new TextEncoder();

/** HMAC-SHA256 as lowercase hex. The secret never leaves Supabase secrets. */
export const hmacHex = async (secret: string, data: string): Promise<string> => {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** L2-normalizes and validates a provider vector (the API returns un-normalized values at 768 dims). */
export const normalizeVector = (values: unknown, dims: number): number[] | null => {
  if (!Array.isArray(values) || values.length !== dims || values.some((x) => typeof x !== 'number' || !Number.isFinite(x))) return null;
  const norm = Math.sqrt((values as number[]).reduce((a, x) => a + x * x, 0));
  if (norm === 0) return null;
  return (values as number[]).map((x) => +(x / norm).toPrecision(7));
};

// ------------------------------------------------------------------ CORS

export const corsHeaders = (origin: string | null, allowed: readonly string[]): Record<string, string> => {
  const h: Record<string, string> = { Vary: 'Origin' };
  if (origin && allowed.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'apikey, content-type';
    h['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    h['Access-Control-Max-Age'] = '600';
  }
  return h;
};
