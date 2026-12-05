# Hybrid search (Stage 2)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here). Public snippets: CLAUDE.md «Privacy». Identity, quotas and the gate: [edge-security.md](edge-security.md).

- SQL function `search_documents(query_text, query_embedding, filters, limit)`: vectors (pgvector) + FTS + pg_trgm (typos), merged via Reciprocal Rank Fusion with configurable weights and k; query expansion with synonyms; filters: source, crop, doc type, category, variety, rootstock, media item, year.
- Frontend: search box, optional facets with counts (source and crop facets included), highlighting, state in the URL (English parameter keys and slugs), result cards showing the source name and a link to the original (YouTube at the timestamp, page URL, etc.).
- Search is unlimited. Without a query embedding (quota) — FTS + trgm only.

## `search` Edge Function (deploy: see CLAUDE.md «Workflow»)

- It is the ONLY public gate: revoke EXECUTE on `search_documents` / `search_facets` from anon/authenticated and call them with the service role. Measure cold/warm latency and the service-role statement timeout.
- Query-embedding cache keyed by a hash of the normalized query (no raw query text), with TTL and size cap; per-user cap on NEW embeddings (HMAC(IP)); budget split that reserves quota for «Запитати AI»; automatic fallback to FTS+trigram (with a UI note) when the embedding quota is exhausted. Verify the official free-tier limits and put them in config.
