# Edge Functions: security (Design notes)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

## Identity, quotas, cost

- **Client IP** only from the trusted platform header (the one the Supabase gateway sets), never the first value of a client-supplied `X-Forwarded-For`. IPv6 is hashed by its /64 prefix. User = HMAC-SHA256(ip-or-prefix, secret); the raw IP is never stored or logged.
- **Reserve before spend:** the atomic quota reservation (user + global) happens BEFORE any LLM call. Query embeddings have their own separate cap (per user and global), so search cannot burn the Gemini quota meant for «Запитати AI».
- Never pass client-supplied options or raw objects to privileged RPCs: build the argument objects on the server from validated fields. Never log secrets, keys, tokens or full request bodies.
- Bot protection (e.g. Cloudflare Turnstile, free) is decided before launch, not now.

## `ask` reuses the search gate (do not duplicate)

- `gate.ts`: `clientSubject` (trusted `cf-connecting-ip`, IPv6 /64, `no-ip` subject), `hmacHex`, `corsHeaders` (+ `ALLOWED_ORIGINS` secret), `normalizeQuery`. Same 4 KB body cap and 500-char question cap.
- Handler shape: `createHandler(deps)` with injected `fetch`/`log`/env, unit-tested under Node like `search/handler.ts`; logs only event codes and counts.
- Quota: counters in the existing `rate_limits` table (new buckets, e.g. `ask_user_day` per HMAC subject and `ask_global_day` with subject `*`), reserved atomically BEFORE any LLM call by a new service-role-only RPC.
- Query vector: the existing `query_embedding_cache` and embedding budget. `ask` spends the 300 embeddings reserved for it and writes the `embed_ask_day` counter (a new reserve RPC or a parameter of `gate_embedding_reserve`); on budget/provider trouble it falls back to FTS + trigram like `search`.
- Retrieval: `search_documents` with the service role and server-built arguments (see above; never `options`).
