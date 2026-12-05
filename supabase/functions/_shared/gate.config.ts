// Settings of the public search gate (Edge Function `search`). Plain constants only (no Node/Deno imports), so the
// function and its Node unit tests share them. Nothing here is a secret; secrets live in Supabase secrets:
//   HMAC_SECRET, GEMINI_API_KEY (custom), SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (injected by the platform).
//
// Gemini free-tier numbers: Google's official rate-limit page does not publish a per-model table for
// gemini-embedding-001; the figures below are community-reported (RPM 100, TPM 30k, RPD 1,000) and match what this
// project observed (the daily quota ran out after ~1,200 embedding requests; RPD resets at midnight Pacific time).
// VERIFY in Google AI Studio (aistudio.google.com/rate-limit) before the first public deploy, then adjust `provider`.
// The same project quota is ALSO used by the offline embedding scripts, so keep some head-room.

export const gateConfig = {
  // Browsers only. Extra origins (e.g. the GitHub Pages site) are added through the ALLOWED_ORIGINS secret (comma-separated)
  // when the owner decides the public address (https only; anything else allows nothing); requests without an Origin header (curl, servers) are still rate limited.
  allowedOrigins: ['http://localhost:4200', 'http://127.0.0.1:4200'],

  // The ONE header trusted for the client address. It must be a header the platform's edge sets itself and a client
  // cannot override. Cloudflare sets `cf-connecting-ip` on every request it proxies. VERIFY after the first deploy
  // (see README "Search gate"): if the header is absent the request is counted against the shared `no-ip` subject
  // with much stricter limits (fail closed). A client-supplied X-Forwarded-For is never read.
  clientIpHeader: 'cf-connecting-ip',

  request: {
    maxBodyBytes: 4096,
    maxQueryChars: 500, // as typed (trimmed); same as the «Запитати AI» limit
    maxNormalizedQueryChars: 1000, // after NFKC, which can lengthen the text; the search SQL reads the first 500
    defaultResults: 20,
    maxResults: 50,
    maxFilterValues: 10, // per filter key
    maxFilterValueChars: 80,
    filterKeys: ['sources', 'crops', 'doc_types', 'categories', 'varieties', 'rootstocks'],
    backendTimeoutMs: 8000, // PostgREST call (the database role timeout is 8 s via the authenticator)
  },

  // Simple per-user limit for search requests (every action except `health`). Fixed windows, atomic in the database.
  rateLimit: {
    perMinute: 30,
    perDay: 1000,
    noIp: { perMinute: 5, perDay: 200 }, // everybody whose address cannot be determined shares ONE subject
  },

  embedding: {
    requestTimeoutMs: 4000,
    breakerSeconds: 900, // after a 429 / auth error from the provider: FTS + trigram only for 15 minutes
    // Provider quota (see the note above) and how this service spends it.
    provider: { requestsPerMinute: 100, requestsPerDay: 1000 },
    budget: {
      dailyTotal: 900, // 90% of the daily quota, for search + ask (offline scripts share the quota too)
      askReserved: 300, // never spent by search: kept for «Запитати AI» (150 answers/day + margin)
      userPerDay: 20, // NEW embeddings one user may cause per UTC day (cache hits are free)
      searchPerMinute: 40, // global, below the provider's 100 RPM and leaving room for ask
      askPerMinute: 40, // global, the same for `ask`
    },
    cache: {
      ttlSeconds: 14 * 24 * 3600,
      maxRows: 5000, // ~15 MB (768 floats per row); oldest-used rows are evicted first
    },
  },
} as const;
