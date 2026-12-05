# Architecture

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

- Frontend: Angular (standalone, signals), mobile-first, GitHub Pages, Router with HashLocationStrategy (so direct links don't return 404).
- Supabase Postgres: tables sources, documents, videos (media items), crops, categories, synonyms, disputes, summaries, ai_log, rate_limits; extensions pgvector and pg_trgm; full-text index (tsvector, 'russian' for now; the search function must allow other configs per language).
- Supabase Edge Function `ask`: RAG orchestration; LLM keys and the HMAC secret only in Supabase secrets.
- RLS on all tables: anon can only read content tables (documents and sources with is_hidden = false, videos, crops, categories, synonyms, disputes, summaries with status published); ai_log and rate_limits — function only, via service role.
- Supabase is the site's single data source; there is no local fallback search.
- Protection against Free-project pausing: a GitHub Actions workflow running a lightweight DB query daily (cron) + manual run (workflow_dispatch). If the project is already paused, I resume it manually in the Supabase dashboard; add short instructions to the README.
- If the database is unavailable, the frontend shows a clear message («База тимчасово недоступна, спробуйте пізніше») instead of errors; request timeouts are handled.
- Model IDs, limits, search weights, snippet length, crops, categories, variety attribute schemas — in config, no hardcoding.
- Stage 7 (optional): CopilotKit for Angular + AG-UI on top of `ask`.
