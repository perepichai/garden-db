# garden-db

An **unofficial, multi-source knowledge base on fruit growing and gardening**: flexible search plus AI summaries with
verified links to the original sources. Not affiliated with any of the sources it indexes. The site UI is Ukrainian;
record content stays in its original language (currently mostly Russian, partly Ukrainian).

Sources and crops are **data, not code**: a new source needs a config file (and, only for a new input format, an adapter),
never a change to the application.

> **Status (Stage 2 in progress).** Source #1 (public YouTube channel of a nursery, mostly sweet cherry) is imported;
> hybrid search works in the database; the Edge Functions and the Angular app are not built yet; nothing is published.

## Three rules

1. **Zero cost.** No paid plans, add-ons or cards. Supabase Free, Gemini API from a Google AI Studio project **without
   billing**, GitHub Pages. If anything asks for payment: stop.
2. **Accuracy.** No invented agronomic facts: answers come only from database content, with links to sources.
3. **Owner control.** Nothing is published, and no public access is opened, without the owner's explicit OK.

## Architecture

```
data/<source_id>/  (raw files, GITIGNORED)           sources/<source_id>.config.ts  (mappings, attribution; committed)
        |                                                         |
        +------------------ scripts/prepare.ts -------------------+   -> data/<id>/prepared/*.jsonl + quality-report.json
                                      |
                              (owner reviews the report)
                                      |
                           scripts/db-import.ts  ->  Supabase Postgres (RLS, column-level grants, pgvector, pg_trgm)
                                      |
                              scripts/embed.ts   ->  Gemini embeddings (free tier, paced, cached)
                                      |
        public.search_documents()  (SECURITY DEFINER, the ONLY public search path)  ->  Edge Functions  ->  Angular site
```

| Path | What lives there |
|---|---|
| `supabase/migrations/` | the schema, in order. Applied with `supabase db push --remote` |
| `supabase/functions/_shared/ai.config.ts` | model IDs and limits only (no secrets); shared by scripts and Edge Functions |
| `sources/<id>.config.ts` | one file per source: column mapping, category map, crop patterns, anonymization, attribution |
| `sources/vocab/` | shared synonym seed + per-source proposals (only `confirmed: true` entries are applied) |
| `scripts/` | the pipeline (below) |
| `web/` | Angular app (not started) |
| `data/` | raw files, prepared output, embeddings cache, backups: **never committed** |

## Contribution workflow (no direct pushes to `main`)

`main` is protected by a GitHub ruleset: no deletion, no force push, a pull request is required (0 approvals), the status check
`guard` must pass, and nobody can bypass it. For every change:

1. Create a branch: `feat/…`, `fix/…` or `chore/…`.
2. Commit (the pre-commit hook runs the guard), run `node scripts/check-forbidden.mjs --all`, push the branch.
3. Open a PR (`gh pr create`, or use the compare link GitHub prints) with a short summary: what changed, migrations, how it was tested.
4. The owner reviews and **squash-merges** in GitHub. The assistant never merges, never pushes to `main`, never edits the ruleset.

Database migrations are applied to the live database only **after** the PR containing them is merged (backup first, dry-run
first), unless the owner says otherwise. Workflows may use only GitHub-owned actions (`actions/*`). The `repo-guard` workflow
runs the same check as the pre-commit hook on every push and pull request, so a skipped hook cannot let data or secrets in. The `web-ci` workflow runs lint, Prettier check, unit tests (Vitest) and the production build of `web/` on every push and pull request (`cd web && npm run check` locally).
## Setup

Requirements: Git, Node.js LTS (22+), and free accounts for Supabase, Google AI Studio and GitHub. Docker is **not** needed.

```bash
npm install                       # installs the Supabase CLI (MIT) as a dev dependency
cp .env.example .env              # then put your Google AI Studio key into .env (GEMINI_API_KEY=...)
npx supabase login                # opens the browser; run it in a normal terminal, not through a tool
npx supabase link --project-ref <your-project-ref>      # asks for the database password
npm run check:forbidden           # scan the repo for data/keys that must never be committed
```

Notes:

- **Always pass `--remote`** to Supabase CLI commands (`db push`, `db query`...). In CLI v3 the default target is a local
  Docker stack that we do not use.
- Keys live only in `.env` (gitignored). The `service_role` key is **not needed locally**: Edge Functions receive it
  from Supabase automatically. Never paste keys into chats, issues or commits.
- A pre-commit hook (`.githooks/`, enabled with `git config core.hooksPath .githooks`) blocks `data/`, `.env`,
  key files, big files and secret patterns from being committed. This repository is **public**.

## The pipeline for one source

Re-running a step for one source never touches other sources, and every step is idempotent.

```bash
npm run source:prepare  -- matsenko-youtube     # raw files -> data/<id>/prepared/ + quality-report.json (no DB access)
#  ... read the quality report, fix the config, repeat; the owner approves before the first import ...
npm run source:import   -- matsenko-youtube     # upsert into Supabase (checkpointed per SQL file)
npm run source:embed    -- matsenko-youtube     # embed active documents (paced, cached, resumable)
npm run source:synonyms -- matsenko-youtube     # review CSVs for the synonym dictionary
```

How the guarantees work:

- **Record identity** is `(source_id, source_doc_id)`: a stable id from the source (YouTube comment id for replies;
  `<video id>@<start second>` for transcript fragments). Media items are identified by **YouTube video id**, never by
  spreadsheet row number. `legacy_no` keeps the old row number so references like "отв.№N" still resolve.
- `content_hash` is for **change detection only** (re-import, re-embed). Records with identical text stay separate
  records; when building AI context, identical `content_hash` values are deduplicated (keep the first, cite both).
- `embed` writes every batch to `data/<id>/prepared/embeddings-cache.jsonl`, skips documents whose input hash is
  unchanged and **stops cleanly when the daily free quota is exhausted**, printing when to re-run it. Re-running resumes.
- `db-import` writes checkpoints to `data/<id>/prepared/import-checkpoint.json` (a SQL file is skipped when it was already
  applied). Owner-controlled fields (`is_hidden`, `permission_status`, `notes`) are never overwritten by an import.

## Rebuild from scratch (the recovery plan)

The Free plan has **no backups**. Everything derivable is rebuilt from: raw files in `data/` + migrations + source
configs + the embeddings cache. **Keep your own offline copy of `data/`: it is the only copy of the raw data** (it is
not in git by design).

1. Create a new Supabase project (Free plan; do not add a payment method), then `npx supabase login` and
   `npx supabase link --project-ref <new-ref>`.
2. `npx supabase db push --remote --yes` applies all migrations.
3. Restore `data/<source_id>/` (raw files + `prepared/embeddings-cache.jsonl` if you have it).
4. `npm run source:prepare -- <id>` (needs `data/<id>/pii-rules.json`, `dispute-review.json` and `keyfacts-corrections.json`), then `npm run source:import -- <id>`, then `npm run source:embed -- <id>`
   (with the cache present this makes **no API calls**; without it, the free daily quota may need two days).
5. Re-apply owner decisions that are not derivable from raw files (hidden records, `permission_status`, notes, settings,
   edited summaries) from the latest backup (below). A restore script is not written yet; the backup files are plain JSONL.

## Backups (zero cost)

`supabase db dump` needs a local `pg_dump`, which is not installed here, so this repo ships its own logical backup:

```bash
npm run backup                    # data/backups/<timestamp>/*.jsonl + manifest.json (row counts + SHA-256)
npm run backup -- --keep 12       # keep the last 12 backups (default 8)
```

- Read-only queries through the linked CLI, no password. Vectors and the generated search column are skipped (rebuilt).
- Run it **after every owner decision that changes the database**. A weekly Windows Task Scheduler job named
  `garden-db backup` runs `npm run backup` (Sundays, 20:00; output appended to `data/backups/backup.log`).
- **Off-machine copy (owner-managed):** copy `data/` and `data/backups/` ONLY to a private location (a private cloud
  folder or an external drive, ideally encrypted). **Never GitHub, never a shared or public link**: these files contain
  commenters' handles and full texts. Where the copy lives (type only, no credentials): **TBD** (the owner makes the first copy later; still pending).
- When a migration adds a table, add it to `TABLES` in `scripts/backup.ts`.

## Adding a new source

1. Put the raw files into `data/<source_id>/` (gitignored).
2. Create `sources/<source_id>.config.ts` (copy `matsenko-youtube.config.ts`): source row (name, type, url, languages,
   crops, `attribution_text`, `permission_status: 'unknown'`), column mapping, category map, crop patterns,
   anonymization settings, and `adapter`.
3. If the input format is new, add `scripts/import/<adapter>.ts` exporting
   `prepare(config, dataDir, otherSourceHashes, extraSynonyms)` that returns `{ source, videos, docs, disputes, report, namesReview }`
   in the common document schema (see `youtube-csv.ts`). No change to the app or the database schema is needed.
4. `npm run source:prepare -- <id>` and read `quality-report.json`: unknown/missing columns, duplicates (also across
   sources), broken links, timestamps, unmapped categories/crops, personal data, records without context.
5. Owner approves, then import and embed. The source appears in search facets, citations and the "About" page
   automatically, because those read the `sources` table.
6. Request permission from the rights holder before publishing; set `permission_status` accordingly.
7. **Extend the search-quality eval** (see [Search quality eval](#search-quality-eval)) once the source is imported and embedded:
   1. add 5-10 queries with graded expected records for the new source/crop to `eval/queries.json` (grade 2 = directly
      answers, 1 = related), including at least 2 cross-source queries once more than one source exists;
   2. re-run `npm run eval -- --compare eval/baseline-<previous date>.json` and save a new baseline with `--save`; check
      that the existing queries did not regress;
   3. for a NEW CROP, extend the variety/rootstock vocabulary and the synonyms first (`synonyms` table and the source
      config), then re-run the eval: unknown variety spellings are the main cause of misses.

## Search quality eval

A fixed, graded eval set lives in `eval/queries.json`: 26 queries (10 Stage 6 queries, 5 typo tests, 11 mixed
entity + topic queries) with 125 graded records. It stores only the query text, the stable `source_doc_id` and a grade
(2 = directly answers, 1 = related/partial), never record text or names. Grades come from the summary lines, independent
of the search results. Queries with fewer than 3 graded records are marked `small` (coarse metrics).

```
npm run eval                                   # live DB through the linked Supabase CLI; cached query vectors
npm run eval -- --compare eval/baseline-2026-12-04.json
npm run eval -- --save --label "<what changed>"   # writes eval/baseline-<date>.json (ranked ids + metrics)
```

The script calls `search_documents` through the linked Supabase CLI (`npx supabase login` + `link`, no database key on
the laptop) with the arguments the `search` gate builds, not through the gate, twice: with the query vector
(production) and text-only (FTS + trigram, the fallback when the embedding quota is exhausted). Query vectors are cached in
`data/<source>/prepared/query-vectors-cache.json` (gitignored); only query texts missing from the cache are embedded
(1 Gemini request each; `--cache-only` forbids that). Metrics: nDCG@5 (gain 2^grade-1), `rel@3` / `rel@5` (graded
records in the top 3 / 5), MRR. Totals are macro averages. Only graded records count, so absolute numbers understate
quality; use the set to **compare** configurations, never as an absolute score. Rule: a change is accepted only if the
total improves and no single query regresses badly.

**Baseline 2026-12-04** (current ranking: vector 1, FTS 1, trigram 0.5, entity 0; `eval/baseline-2026-12-04.json`):

WITH query vectors (production):

| set | nDCG@5 | rel@3 | rel@5 | MRR |
|---|---|---|---|---|
| total | 0.41 | 1.19 | 1.69 | 0.69 |
| total excl small | 0.39 | 1.24 | 1.81 | 0.73 |
| stage6 | 0.45 | 1.30 | 1.50 | 0.76 |
| typo | 0.45 | 1.40 | 2.40 | 0.75 |
| mixed | 0.36 | 1.00 | 1.54 | 0.61 |

Text only (FTS + trigram fallback):

| set | nDCG@5 | rel@3 | rel@5 | MRR |
|---|---|---|---|---|
| total | 0.25 | 0.69 | 1.15 | 0.50 |
| total excl small | 0.24 | 0.81 | 1.24 | 0.56 |
| stage6 | 0.35 | 0.70 | 1.50 | 0.61 |
| typo | 0.23 | 1.20 | 1.40 | 0.53 |
| mixed | 0.17 | 0.46 | 0.73 | 0.39 |

Per query, with vectors (`*` = small set):

| query | grp | graded | nDCG@5 | rel@3 | rel@5 | MRR |
|---|---|---|---|---|---|---|
| калій * | stage6 | 2 | 1.00 | 2 | 2 | 1.00 |
| K2O * | stage6 | 2 | 0.83 | 1 | 1 | 1.00 |
| саммит на всл-2 | stage6 | 6 | 0.48 | 1 | 1 | 1.00 |
| чим обробити від вишневої мухи | stage6 | 6 | 0.61 | 3 | 4 | 1.00 |
| заморозки під час цвітіння | stage6 | 6 | 0.56 | 2 | 2 | 1.00 |
| запилювач для Фолфера | stage6 | 6 | 0.30 | 1 | 1 | 0.50 |
| кербовка коли | stage6 | 5 | 0.19 | 1 | 1 | 0.33 |
| розтріскування Lapins | stage6 | 4 | 0.17 | 0 | 1 | 0.25 |
| схема посадки UFO | stage6 | 7 | 0.21 | 1 | 1 | 0.50 |
| Rita S-алелі | stage6 | 6 | 0.14 | 1 | 1 | 1.00 |
| самит | typo | 6 | 0.23 | 1 | 1 | 0.50 |
| лапинз | typo | 6 | 0.39 | 1 | 2 | 1.00 |
| кордиа | typo | 6 | 0.28 | 0 | 2 | 0.25 |
| фолфир | typo | 6 | 0.53 | 2 | 3 | 1.00 |
| гедельфенген | typo | 6 | 0.80 | 3 | 4 | 1.00 |
| Kordia запилювач | mixed | 6 | 0.39 | 1 | 2 | 0.33 |
| Summit розтріскування | mixed | 6 | 0.55 | 2 | 2 | 1.00 |
| Lapins ВСЛ-2 | mixed | 3 | 0.00 | 0 | 0 | 0.17 |
| гедельфинген опылитель | mixed | 6 | 0.42 | 1 | 2 | 1.00 |
| персик курчавість | mixed | 3 | 0.65 | 1 | 2 | 1.00 |
| кербовка Summit * | mixed | 2 | 0.14 | 1 | 1 | 0.33 |
| UFO ВСЛ-2 схема * | mixed | 2 | 0.00 | 0 | 0 | 0.00 |
| Regina запилювач | mixed | 4 | 0.77 | 2 | 3 | 1.00 |
| Techlovan запилювач | mixed | 5 | 0.37 | 1 | 1 | 1.00 |
| Lapins запилювач | mixed | 6 | 0.15 | 1 | 2 | 0.50 |
| Kordia розтріскування * | mixed | 2 | 0.49 | 1 | 2 | 0.33 |

### Known weak spots (ranking tuning DEFERRED until there are more sources)

Owner decision (2026-12-04): search quality is good enough for now; tuning waits until the database has more
sources/crops, because a one-source tuning would overfit. Known weak spots:

- «розтріскування Lapins»: the entity name dominates the topic; the corpus has only general cracking records that mention
  Lapins (no grade-2 record exists, nDCG@5 0.17). Entity + topic queries are the weakest group (mixed nDCG@5 0.36).
- «K2O» / «калій»: not a tokenization or synonym bug (`k2o` stays one token and is in the potassium synonym group). The
  corpus has only 2 records about potassium and no record contains the string "K2O"; the text-only fallback still ranks
  a potassium record first.
- Low-scoring queries to watch: «Lapins ВСЛ-2» (0.00), «UFO ВСЛ-2 схема» (0.00), «Rita S-алелі», «кербовка Summit»,
  «Lapins запилювач».

Three candidate fixes, all configurable settings (nothing hardcoded), to be evaluated on this set once more sources exist:
(a) a "matches all query terms" tier in the FTS branch; (b) vector weight 0.6 (and 0.8 for comparison);
(c) entity-aware ranking: when the query contains a known variety/rootstock, a soft boost on the derived tags and the
remaining words ranked as the topic. Earlier single-query experiments (vector weight 0.4 and 0.6, entity weight 0.1 to
0.3) gave only small or mixed effects, which is why the decision needs the full set.

## Search gate (Edge Function `search`)

The function `supabase/functions/search` is the ONLY public entry to search. `search_documents` and `search_facets`
are closed to `anon`/`authenticated` (migration `20261204120000`); the function calls them with the service role. It adds
what the database RPCs cannot: per-user rate limiting, a query-embedding cache, an embedding budget and an automatic
fallback. All limits live in `supabase/functions/_shared/gate.config.ts` (nothing hardcoded elsewhere).

**Request** (`POST /functions/v1/search`, JSON, at most 4 KB): `{ "action": "search", "q": "...", "filters": {...}, "limit": 20, "facets": true }`
or `{ "action": "health" }`. Only these fields are read; filters are limited to six known keys, at most 10 values of
80 safe characters each; `limit` 1..50; `q` 1..500 characters as typed (Unicode normalization may lengthen it). The server builds the database arguments itself: the
client's JSON is never forwarded and the privileged `options` argument is never passed.

**Response**: `{ rows, facets, vectors: "cache" | "fresh" | "none", degraded }`. `degraded: true` means the query vector was
not used (budget spent, per-user cap, provider trouble): results come from full-text + trigram only and the site shows
the note «Смисловий пошук тимчасово недоступний». Errors are generic (`400/403/413/429/503`), with no internals.

| Protection | How |
|---|---|
| Client identity | ONLY the header in `clientIpHeader` (`cf-connecting-ip`, set by the platform's edge); a client `X-Forwarded-For` is never read. IPv6 is reduced to its /64 prefix, IPv4-mapped IPv6 to IPv4. Subject = HMAC-SHA256(address, `HMAC_SECRET`), truncated; the raw address is never stored or logged. No usable header: everybody shares ONE strict `no-ip` subject (fail closed). |
| Request rate | 30 per minute and 1,000 per day per user (5 / 200 for `no-ip`); atomic fixed windows in `rate_limits` (`gate_take`). `429` with `Retry-After`. |
| Query-embedding cache | `query_embedding_cache`, key = HMAC of the case-folded normalized query (no query text stored), TTL 14 days, at most 5,000 rows (about 15 MB), least recently used evicted first. A cache hit costs no provider request. |
| Embedding budget | Reserved atomically under one advisory lock BEFORE any provider call (`gate_embedding_reserve`): per user 20 NEW embeddings per UTC day; global 40 per minute; global search budget 600 per day = daily total 900 minus 300 reserved for «Запитати AI» (the future `ask` writes the `embed_ask_day` counter and shares the total). |
| Provider trouble | 429/401/403 from the provider trips a 15-minute circuit breaker (no further provider calls); a timeout or 5xx gives the reservation back. In every case the search still answers from full-text + trigram with `degraded: true`. |
| Logging | Only event codes and counts (`search`, `rate_limited`, `error`, with `vectors`, `rows`, `ms`). Never the query, the address, a key or a request body. |
| CORS | Allowed origins: `localhost:4200` + the `ALLOWED_ORIGINS` secret (comma-separated; add the public site address before the first public deploy; `https` entries only, a path or final slash is ignored). Other browser origins get `403`. Non-browser clients are still rate limited. |

**Gemini free-tier limits.** Google's official rate-limit page does not publish a per-model table for
`gemini-embedding-001`. The community-reported free-tier figures (RPM 100, TPM 30k, RPD 1,000) match what this project
saw (quota exhausted after about 1,200 embedding requests; daily quota resets at midnight Pacific time). They are in
`gate.config.ts` (`provider`) with a comment. **Verify in Google AI Studio (aistudio.google.com/rate-limit) before the
first public deploy.** The offline embedding scripts share the same project quota.

**Secrets** (Supabase secrets only, never in the repo): `HMAC_SECRET` (new, random, 32+ bytes), `GEMINI_API_KEY`,
optional `ALLOWED_ORIGINS`. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected by the platform.

**Deploy** (needs the owner's explicit OK; see the plan in the PR): `npx supabase functions deploy search --no-verify-jwt`
(the project uses publishable keys, which are not JWTs; the function does its own abuse control).

**Verify the address header after the first deploy** (the one assumption that cannot be tested offline): send two
requests that differ only in a fake `X-Forwarded-For`; both must be counted for the SAME subject, and a request with a fake
`cf-connecting-ip` must not change it. If the platform does not set the header, change `clientIpHeader` in the config.

**Rollout 2026-12-04 (done)**: 3 migrations applied after a backup and dry run; secrets set; deployed with `--no-verify-jwt`. Smoke tests passed:
search (fresh and cached vector), `400` on bad input, anon RPC `search_documents` / `gate_*` denied (`42501`), anon `crops` read still `200`,
`429` after 30 requests per minute, per-user cap (the 19th new embedding of a user in a day answers `degraded: true` with results), manual
keep-alive run green. Address header: a client-supplied `X-Forwarded-For` and `X-Real-IP` do not change the counted subject, a client-supplied
`cf-connecting-ip` is rejected by the platform edge with `403` before the function runs, and the GitHub runner got its own subject (two
subjects, no `no-ip` rows). Billing page: Free plan, spend cap on, no invoices, no payment method.

**Measured**: database side (service role, warm, 20 results): about 30-80 ms for a typical query, up to about 230 ms for the
slowest eval query; facets 65-270 ms. The `service_role` has no `statement_timeout` of its own: PostgREST requests inherit
8 s from the `authenticator` login role (anon 3 s, authenticated 8 s); the SQL session used for admin work has 2 min. The
function's own backend timeout is 8 s and the provider timeout 4 s. Cold-start and end-to-end latency are measured after
the first deploy and recorded in the PR.

Tests: `npm run test:functions` (Node, no network; fake fetch) and CI workflow `functions-ci`.

## AI answers (Edge Function `ask`) — not deployed

`supabase/functions/ask` is built in steps ([docs/spec/agentic-ui.md](docs/spec/agentic-ui.md)): the gate, the daily quota, retrieval,
one model call and the server-side validation of its reply. The site calls it (`JsonAnswerSource`); until it is deployed,
every question on a production build ends as «не вдалося отримати відповідь» with the search results.

- **Request** `POST /functions/v1/ask` `{ "question": "..." }` (at most 4 KB, question 1..500 characters).
  **Response**: `AskResponse` of the shared UI catalog, always with `quota { user_remaining, user_limit,
  global_exhausted, resets_at }`; status `ok`, `not_found`, `user_limit_reached`, `global_limit_reached`, or
  `ai_unavailable` when retrieval or every provider fails after the reservation. Errors before a reservation are generic
  (`400/403/405/413/503`); an invalid request counts nothing.
- **Quota**: 20 questions per user and 150 answers in total per UTC day (temporary; only in `_shared/ai.config.ts` →
  `ask.quota`). `ask_quota_reserve` (service role only, migration `20261204130000`) checks and counts both in one
  transaction under an advisory lock, before anything costs provider quota. Only a question that ends `ai_unavailable`
  gets its unit back: `ask_quota_refund` (service role only, migration `20261207130000`) deletes that request's own row of
  `ask_reservations` and decrements the counters only if it found it, so never twice and never more than was reserved
  (owner decision 2026-12-07), within daily refund caps (`ask.quota.refunds`: 5 per user, 50 in total; past a cap the
  unit stays counted, so 20 / 150 still bound provider calls). A limit that is already reached is refused without taking
  the lock. If the database does
  not answer, `ask` answers `503` and calls nothing. There is no per-minute limit (owner decision).
- **Time limits**: one deadline for everything up to the answer (`ask.deadlineMs`, 28 s; a call cut by it counts as a
  timeout, so the reply is `ai_unavailable`), then 2 s for `ai_log` and the refund, side by side (`ask.logTimeoutMs`). The site waits 40 s
  (`appConfig.askTimeoutMs`; a test keeps the margin) and never retries.
- **Gate**: shared with `search` (`_shared/edge.ts`, `_shared/gate.ts`): allowed origins + `ALLOWED_ORIGINS`, body cap,
  user = HMAC of the trusted client-IP header (`HMAC_SECRET`); requests without it share one subject, so one quota.
- **Retrieval** (`ask/retrieval.ts`, settings in `ai.config.ts` → `ask.retrieval`):
  1. query vector through the same cache and circuit breaker as `search` (`_shared/query-vector.ts`), but the budget of
     `ask`: `ask_embedding_reserve` spends the 300 embeddings per day that `search` leaves free (`embed_ask_day`, 40 per
     minute). No vector (budget, provider trouble): full-text + trigram only;
  2. `search_documents` with server-built arguments, `exclude_low_info`, top 15;
  3. `ask_context` (service role only): the records with their text, the previous and next transcript fragment of the
     same video, and **published** disputes linked to a found record. Anonymous visibility applies (hidden sources,
     videos and documents never leave the database); the internal `context` notes are not returned;
  4. records with identical text (`content_hash`) are one context block citing all of them; a record without an `https`
     link is dropped, since nothing could cite it;
  5. entity hints: variety / rootstock / product / term names of the `synonyms` table found in the question.
- **Context budget** (`ask/context.ts`; `ai.config.ts` → `ask.context`, `ask.models`): counted in estimated tokens
  (characters / `charsPerToken`) per provider, instructions and schema included. Found records go in search rank order,
  each ONLY as the «коротко» the site shows of it (the summary prefix of `catalogConfig.summaryChars`, the same
  `truncateSummary()` cut; owner decision 2026-12-07, #37): no commenter question, no `text_clean`, so every claim can be
  checked on the site. Retrieval still searches the full text. A record with an empty summary is skipped; the first
  record that does not fit ends the list. Previous / next fragments only around the first 3 transcript hits, while room is
  left. Identical texts are one source number that cites all their records.
  | provider | model | input budget | max output | measured on 11 queries (2026-12-04) |
  |---|---|---|---|---|
  | Gemini (only) | `gemini-3.5-flash-lite` (12 s per attempt, one retry on the same model) | 12,000 | 800 | all found records; real input about 4.6–6.8K tokens (measured before #37: summary + question + excerpt; now far less) |

  Model order (owner decision 2026-12-07, after Flash timed out live): Flash-Lite only; on a 5xx, 429 or timeout ONE retry on the same model after 1 s, only if the 28 s deadline still leaves 5 s and the provider does not ask to wait over 3 s (`ask.retry`).

  Later: Groq (Free plan only) as a second provider; its code and settings are kept, disabled by `ask.providers`.
- **Free-tier limits** (official docs, read 2026-12-04): Google publishes **no** per-model free numbers; they are shown
  per project at `aistudio.google.com/rate-limit` (read only; do not click «Set up billing» / «Upgrade»). Free-tier
  content is used to improve Google products. If Gemini fails, the answer is `ai_unavailable` and the site shows the
  search results.
- **Structured output** (`ask/provider-schema.ts`): derived from the zod schema; `oneOf` → `anyOf`, `const` → one-value
  `enum`, every property required (optional ones nullable), `additionalProperties: false`, no length keywords. Gemini:
  `generationConfig.responseFormat.text.schema`. The reply is always validated with zod afterwards. Verified with one
  real Gemini call.
- **Probe** (spends one real request): `node --env-file=.env scripts/llm-probe.ts gemini`, invented sources only.
- **Server validation** (`ask/answer.ts`): only source numbers given to that call; claims repeating 20 words in a row of
  a source are dropped; markup and links stripped from all model text; variety / comparison / list names checked against
  the vocabulary or the cited sources; «disputed» needs two different texts or a published dispute; missing variety
  attributes are added as `not_found` with labels from `_shared/crops.config.ts`; at most 15 sources. A block that
  fails these checks keeps its claims as a plain answer.
- **ai_log** (migrations `20261204150000`, `20261207120000`; service role only): question (e-mails, phones and handles
  removed), cited record ids, provider, `not_found`, `name_flag` (a generic pattern matched the answer; nothing is
  rewritten), `attempts` (one reason code per failed provider attempt, e.g. `gemini:http:503`; a check constraint
  admits codes only), time. No IP, no user id. The function log has codes and counts only.
- **Deno**: `supabase/functions/ask/deno.json` maps `zod` to `npm:zod@4.6.7` (checked with `deno check` and `deno run`
  under Deno 2.9.6; the hosted runtime is verified at the first deploy).
- **Rollout** (each step only with the owner's OK): merge → backup → `db push --dry-run --remote` → `db push --remote`
  → deploy with `--no-verify-jwt` (secrets: `HMAC_SECRET`, `GEMINI_API_KEY`, optional `ALLOWED_ORIGINS`).
  `20261204130000` (quota), `20261204140000` (retrieval), `20261204150000` (ai_log) `20261204160000` (dispute review) and `20261207120000` (ai_log attempts) are applied; `20261207130000` (quota refund) is applied after its PR is merged. **Order: apply `20261207130000` BEFORE deploying an
  `ask` that expects it** (the new `ask` refuses a reservation without an id, and the old database function counts the unit
  first, so a function deployed too early answers 503 and spends a unit per question). After a deploy: the 21st question of a day is rejected, and 20 parallel requests do not overshoot.

### AI answer check (manual)

`eval/ask-queries.json`: 20 questions of our own wording, every intent, known disagreements of the sources, one settled
dispute and two off-topic ones. `npm run eval:ask` lists them and sends nothing; `npm run eval:ask -- --yes` asks the
**deployed** `ask` with the public key, as the site does (`--only id,id` for some). **It spends quota:** each question is
counted against YOUR connection (20 is one user's whole day: the site then refuses your own questions until the reset)
and may call Gemini. It stops on an HTTP error, no reply (timeout, network), an unreadable reply, a reached limit or two
`ai_unavailable` in a row. «FAIL» = the response contract or a rule is broken (off-topic answered, a link in a claim);
«warn» = a model or data choice to judge by reading the reply. Full replies go to `data/eval-ask/` (private). By hand:
read each claim against its source link, and check that disagreements show every version.

### Web bundle size

Production build of 2026-12-05 (after PR 12), raw / estimated transfer:

| chunk | raw | transfer |
|---|---|---|
| initial (main + styles) | 302.40 kB | 80.70 kB |
| `ask-page` (home, lazy) | 121.94 kB | 32.61 kB |
| shared lazy chunk (loaded with it or with the search page) | 60.48 kB | 16.22 kB |
| block components, 6 lazy chunks | 0.8–2.6 kB each | ≤ 1.2 kB each |
| `search-page`, `about-page` | 8.17 / 5.42 kB | 3.09 / 2.17 kB |

Budget (`angular.json`): initial warning 500 kB, error 1 MB.

## Owner corrections of single cells

Editorial rule for a summary line (`key_facts`, the only text shown publicly): it states only what its own record says.
No added figures, years or ratings, no facts from other records, no editor's guesses, service notes or internal record
numbers (the quality report lists «№N» mentions: `context.summaries_citing_record_numbers`). Uncertainty from noisy subtitles
stays, marked «(?)». The date of a reply is shown on its card from the record, not from the line.

`data/<source_id>/keyfacts-corrections.json` (private; `files.corrections` in the source config; **back it up with
`data/`**): `{ "corrections": [{ "type": "answer" | "transcript", "no", "field", "old_sha256", "new", "why" }] }`.
`field` is the English column name of the config (`key_facts`, `fragment_text`, `entities`, …) and `old_sha256` the hash
of the cell as read. Corrections replace raw cells before any processing, so the new text goes through the same name
rules. Only content fields can be corrected (never numbers, links or times, which identify records), and a shortened
fragment keeps its rank among near-duplicates. The key is optional in a source config; once configured, the file is
required (empty: `{"corrections":[]}`). The quality report lists corrected records that an approved dispute links:
re-check those disputes. `source:prepare` fails if the file is missing, a record or field is not found, an entry is duplicated, or the old
text changed since it was approved. A summary-line correction does not change `content_hash`; the import still updates
the record and `source:embed` re-embeds it (its input hash covers the summary line).

## Contradictions (disputes)

Source: the contradictions section of the source's material, plus the owner's review in
`data/<source_id>/dispute-review.json` (private; `files.disputeReview` in the source config; part of the private backup of
`data/`). Per topic: `decision` publish | drop, `status` open | resolved | conditional, `fragments` (expressions that all
must match a transcript fragment of a referenced video for it to be linked; answer links are always kept), `resolution` +
`resolution_records` for a settled one, `topic_match` (expressions, all must match, that a claim needs to be about a settled dispute), optional
`version_override`. The configured file is required: `source:prepare`
fails when it is missing.

1. `source:prepare` applies the review (`scripts/lib/disputes.ts`); links before / after are in the quality report
   (`disputes.links`), together with problems (unreviewed topic, resolution without records).
2. `source:import` upserts them and rebuilds this source's links. It **never publishes**: a new or changed dispute
   (its text, or its set of linked records and resolution carriers) is a draft, a dropped one stays in the table as `dropped` with the reason.
3. `node scripts/disputes-publish.ts <source_id>` writes the SQL; with `--apply` it first compares the database with the
   review (versions, status, line, caption, `topic_match`, links; any difference aborts and is listed), then publishes the
   approved drafts that have a visible, citable linked record (settled ones: a non-blank line and all its carriers
   visible). Owner's OK required.

In answers an open dispute may appear as the `disputes` block. A resolved or conditional one is never shown as an open
conflict: `ask` adds a server-written clarification («Уточнено автором» / «Залежить від умов», or the dispute's own
`caption` from the review file) with the records carrying the resolution. If ANY of those records is hidden, the
dispute is invisible to anon (line included) and `ask` shows no clarification. Anon reads only
`dispute_documents(dispute_id, document_id)`; `is_resolution` is internal.
Migration `20261204160000` (applied 2026-12-05). The SQL rules above are tested on all migrations in an in-memory Postgres
(`supabase/tests/disputes-db.test.ts`, PGlite, part of `npm run test:functions`).

## UI block catalog (shared by `ask` and the web app)

`supabase/functions/_shared/ui-catalog/` is the single source of truth for «Запитати AI» answers ([docs/spec/agentic-ui.md](docs/spec/agentic-ui.md)):
`schemas.ts` (zod 4: the model's output, the `ask` response, every block's props, `SourceRef`), `validate.ts` (the
"drop, do not fail" rules, used by the server on the model's output and by the client on the response),
`catalog.config.ts` (limits) and `fixtures.ts` (PLACEHOLDER responses for UI work: no real facts or sources).

- Node: tested by `npm run test:functions` (zod comes from the root `package.json`).
- Web: imported as `@ui-catalog/*` (path in `web/tsconfig.json`; `zod` is mapped to `web/node_modules/zod`, so web CI
  needs only `web/` dependencies). Both copies of zod are pinned to the same exact version: upgrade them together.
- Deno (Edge Functions): the function's `deno.json` maps `zod` to `npm:zod@<same version>` (`ask/deno.json`, kept equal by a test).
- Import zod as `import * as z from 'zod'`: with `import { z }` the bundle was about 3x larger (95 vs 30 KB gzip).
- Import extensions: inside `web/` import WITHOUT `.ts`, relative paths and `@ui-catalog/*` alike (enforced by ESLint
  `@typescript-eslint/no-restricted-imports`); `allowImportingTsExtensions` in `web/tsconfig.json` exists only because the
  shared catalog files import each other with `.ts` (needed by Node and Deno).
- Fixtures never ship to users. In `web/`, `@ui-catalog/fixtures` may be imported only by `*.spec.ts` and by dev-only
  `*.dev.ts` files that the development build swaps in through `fileReplacements` (ESLint; type-only imports are fine).
  web-ci then runs `npm run check:bundle` (`web/scripts/check-bundle.mjs`) on the production build: it fails if the
  fixtures text («Заглушка», `example.org/media/`) is found in any bundle file, so a lazy `import()` is caught too.
  Keep those markers in `fixtures.ts` and never use them in app code.
- The AI page (`#/`) talks to a transport behind `ANSWER_SOURCE` (`web/src/app/ask/answer-source.ts`). The development
  build (`ng serve`, and `ng test`) swaps `answer-source.provider.ts` for `answer-source.provider.dev.ts`, which answers
  from the fixtures; a keyword in the question picks one (`порівняй` → comparison, `сорт` → variety card, `запилюв` →
  list, `коли` → timing, `суперечн` → disputes, `манго` → not found, `ліміт` / `всім` → limits, `помилка` → unavailable;
  anything else → answer). The production build uses `JsonAnswerSource` (one POST to `ask`, no retry), chosen by
  `appConfig.answerSource` (`'off'`: no request is made). `ng serve -c live` runs the dev server against the real
  function (it must be deployed; every question spends the daily quota).
- A test fails if the zod versions in `package.json` and `web/package.json` differ.
- `SourceRef.summary`: `null` or `''` (empty key_facts) is a valid state, never a reason to drop a source; the UI then
  hides the «Коротко:» label. The text is cut by `truncateSummary()`, which mirrors the SQL `kf_prefix` (tested against
  values produced by the live SQL), so «коротко» is the same in search and in AI answers. `catalogConfig.summaryChars`
  must equal `settings.search.snippet_chars` (260).
- The providers get a derived schema (see «AI answers» → «Structured output»); the checks of the model's free text live
  in `ask/answer.ts`.

## Pre-deploy checklist (must be done before the first public deploy)

Owner decision (2026-12-04): these items from the security re-review are deferred; nothing is public until each is done.

- [ ] **PII leftovers** (record numbers as in the re-review): 259 (mask the whole address phrase), 207 and 723 (code-like
  nicknames: cross-check with `question_author` in memory), 622 (context), 350 (owner decides). Then re-scan the corpus
  (`npm run source:prepare`, PII scan), re-import and re-embed the changed records.
- [ ] **Repo guard hardening** (`scripts/check-forbidden.mjs`, `repo-guard.yml`): UTF-16 files, key patterns in files with
  binary-looking names, `password=` patterns, `*.sql` outside `supabase/migrations`, data-like JSON, CI that scans EVERY
  commit of a pull request (not just the tip), actions pinned to commit SHAs.
- [ ] **`takedownContact`** set in `web/src/app/core/config.ts` (a dedicated project mailbox, never a public GitHub issue).
- [ ] **Strict CSP** via `<meta>` in `web/src/index.html` (GitHub Pages sends no headers).
- [ ] **Licences accepted as build-time only**: `lightningcss` (MPL-2.0) and `caniuse-lite` (CC-BY-4.0) are not shipped in
  the site bundle; accepted by the owner.
- [ ] Gemini free-tier limits confirmed in AI Studio and `gate.config.ts` adjusted (see Search gate).
- [ ] `ALLOWED_ORIGINS` secret set to the public site origin (`https://host`, e.g. `https://<owner>.github.io`; used by
  `search` and `ask`); address header behaviour verified (see Search gate).

## Resuming a paused Supabase project

Free projects are paused after about a week of low activity (a keep-alive GitHub Action prevents this, see below). If the
site shows "the database is temporarily unavailable":

1. Open the Supabase dashboard, select the project, click **Restore project**, and wait a few minutes.
2. **Do not click** Upgrade, compute add-ons, PITR or anything asking for a card.
3. Don't leave a project paused for months: Supabase limits how long a paused Free project can be restored
   (check the current window in the Supabase docs). Take a backup beforehand.

**Keep-alive (built):** `.github/workflows/keepalive.yml` runs daily (06:17 UTC) and on demand (Actions → keepalive →
Run workflow). It makes two read-only calls with the **public anon/publishable key only** (repository secrets
`SUPABASE_URL`, `SUPABASE_ANON_KEY`; never `service_role`): a table read and the search function. First manual run:
success. GitHub disables scheduled workflows after 60 days without repository activity: re-enable it in the Actions tab.
  After the search gate rollout the second check calls the Edge Function (`action: search`, `q: UFO`, one result, no facets) instead of
  the closed RPC; its vector is cached for 14 days, so the cost is about one embedding every two weeks.

## Security and privacy model

- **Closed default privileges (migration `20261204100000`)**: new tables and functions created by the migration role start with NO access for
  `anon`/`authenticated` (and functions are no longer executable by PUBLIC). Every migration that adds one must grant exactly what is
  needed (column-level `select` plus an RLS policy, or `execute` for a public gate only). Internal tables (`rate_limits`,
  `query_embedding_cache`) have RLS on, no policies and no grants; only SECURITY DEFINER functions touch them.
- **The function default is GLOBAL**: the revoke of EXECUTE from PUBLIC on future functions applies to every schema where `postgres` creates
  functions. Any future `CREATE EXTENSION` that installs functions, and every new function, needs explicit `grant execute` to the roles
  that must call it (usually `service_role` only).
- **Search is reachable only through the Edge Function `search`** (see "Search gate"); the database RPCs are closed to anon.

- **RLS on every table.** `anon` has **column-level** `SELECT` only: no `text_clean`, `text_original`, `question`,
  `key_facts`, `context`, vectors, `sources.notes`, `sources.permission_status`, `videos.meta`. Hidden documents,
  sources and videos are invisible. No writes.
- **Search is a `SECURITY DEFINER` function** (`public.search_documents`): it returns metadata plus a short snippet,
  never commenters' questions, with hidden material filtered. **For replies the snippet is the summary line**
  (`key_facts`, `snippet_kind = summary`, to be labelled «коротко» in the UI): it almost never names anyone and is not
  the author's verbatim text. **Since B1 this holds for transcript fragments too**: the snippet of EVERY document is a fixed
  prefix of its summary line (`snippet_kind` is always `summary`), identical whatever the query is; only the highlighting
  depends on the query. (Before B1, 24 rare-word queries reconstructed 86.9 % of a fragment's text that is not in the
  summary; now 0.0 %, re-tested after every later change with `attack-window`.) Public errors are generic («request took
  too long» / «invalid request»); `query_embedding` and `result_limit` are parsed inside the function and bad values are
  ignored/clamped (B4). All definer functions run with `search_path = ''` (B5). Anonymous column grants are minimal (B2):
  no `text_clean`, `key_facts`, `context`, vectors, `source_doc_id`, `is_hidden`, `synonyms`, `settings`; visibility is decided
  by definer helpers in the non-exposed schema `private`. Hidden source/video hides its documents and their dispute links;
  disputes are `draft` until the owner sets `publication_status = 'published'` (B3, all 26 start as draft). Trigram typo
  matching runs only for query words without an exact match, at most 3 (B6/B6b): 12-word questions now take about 0.35 s
  (before: HTTP 500 at the 3 s limit). The Supabase advisor
  warns about public definer functions (0028/0029): **accepted by design**, because it is the only way to offer search
  without exposing full texts.
- **`options` of the search function is ignored for the public.** It used to be overridable by anyone (snippet length,
  row limits; a test returned 102 rows and 1,654-character snippets). Now `search_documents()` is a thin wrapper over an
  internal `search_documents_core()` (not callable by anon) and honours `options` only for the service role / database
  admins. Filters are sanitized (`_clean_filters`): unknown keys, wrong types and oversized lists are ignored.
  `search_facets()` returns counts by source/crop/type/category/variety/rootstock (disjunctive: a facet ignores its own
  filter) over the top candidates of the query.
- **Highlighting** uses the private-use characters U+E000/U+E001 in the snippet. The client must HTML-escape the text and
  then turn the sentinels into `<mark>`.
- **Anonymization** of third-party comments: the `question_author` column is never imported; `@mentions` are removed;
  the asker's name (derived in memory from the dropped handle) is removed from replies; Latin/nickname openings such as
  "Name Surname!" are removed by a general rule with a local audit list (`names-review.csv`). Residual risk: names in the
  middle of text for askers whose handle does not reveal them, single-word nicknames, and names inside other
  commenters' thread context. Because public snippets of replies are summaries and full texts are not exposed, the
  exposure is small, but it is not zero: it must be stated on the «Про проєкт» page together with the takedown process.
- **Data minimization (Phase A).** The database stores only the scrubbed text. `text_original` is NOT stored (the raw text
  lives only in the local `data/` files; `content_hash` is computed at prepare time). `speaker` (a free-text name) was
  replaced by `speaker_roles` (roles only: author, nursery_channel, nursery_staff, garden_owner, guest, other, unknown;
  never a name or a region). `context` (thread context, other commenters' words) is INTERNAL ONLY: not readable by anon, not
  in the full-text vector, never in the embedding input. `terms` is not readable by anon.
- **Personal-data rules** (`scripts/lib/pii.ts`, run by the import adapter, so every re-import keeps them): name pairs,
  vocative single words, sentence openers that are given names or surname-like, initials, nicknames in address position,
  phone numbers of 9+ digits (`scripts/lib/phones.ts`: a digit group is excused only when the whole of it reads as dates
  (possibly after one short number, as in a designation), a rising range of round amounts or an evenly stepped series of
  sizes; the usual Ukrainian and `+380` / `+7` spellings are found even next to such things), e-mails, profile links and foreign @handles
  are replaced by «[користувач]» / «[контакти]»; a private name of the local rules can list records where the same word
  is something else (`notIn`: record ids; a stale entry, or a record where the rules also remove that word as part of a
  name, stops the import; the owner's `pii-oracle.txt` list is never excused);
  a name found in a record is removed from the rest of that record, and surnames found in pairs are removed everywhere.
  Never redacted: protected phrases (`scripts/lib/protect.ts`: every vocabulary spelling, the source's list of variety /
  rootstock / product names in `sources/vocab/<id>.protected.ts`, and from the local rules `publicPersons` (full names)
  and `publicSurnames`; whole words, Cyrillic ones with case endings), the channel author, places and
  brands, and the
  records named in the explicit config rule `recommendedSellers` (sellers the author recommends publicly; their
  contacts are still redacted). Contacts, handles and the owner's private
  names and pairs are replaced even inside a protected phrase. A single protected word does not shelter a person: a
  pair with an unknown word, initials, nicknames, the asker's name and a form of address are still replaced unless a
  longer phrase, a cue («сорт», «подвой», «препарат») or a list of such names says otherwise (for the asker's name only
  a longer phrase counts; a word before a comma in running text is not a form of address). What the word rules and the
  propagation suppressed is listed in the local `prepared/pii-shielded.csv`. Words the rules still take for a person (places, ordinary words,
  brands, varieties) are audited **per record** in `sources/vocab/<id>.not-names.ts` (never personal names): they are kept
  in that record only, a finding that holds any other word stays whole, and private names, contacts and handles are never
  affected. The quality report lists entries that no longer match (`audited_non_names_missing`). The lists of public and private names are in the LOCAL file
  `data/<source_id>/pii-rules.json` (never committed: **back it up together with `data/`**). An independent scanner
  (`npm run` → `node scripts/pii-scan.ts <id> --rules`) and an oracle (every removed surname must be absent from every
  text column; the owner may add the reviewer's own list to `data/<id>/pii-oracle.txt`) verify the result.
- **Tags have provenance.** `varieties` / `rootstocks` come from the source sheet; `varieties_derived` /
  `rootstocks_derived` are derived from the text (exact whole-token match through applied synonym groups) and can be
  recomputed or dropped. Search filters and facets use both.
- **AI answers** never name private individuals («автор питання» / «коментатор»); a generic name-pattern check on the
  output only flags (boolean `name_flag` in `ai_log`, no names stored). Result cards carry no takedown link (owner decision
  2026-12-04): the correction/removal contact lives on «Про проєкт» only. The residual privacy risk is re-checked
  before the first public deploy.
- **Takedown requests.** Set `is_hidden = true` immediately on the record (or on a whole source), review, reply within
  7 days, keep a request log without unnecessary personal data. `is_hidden` is never overwritten by an import.
- **Publicly shown:** summaries, short snippets and links to the original (YouTube at the timestamp). Substantial parts
  of third-party material are not reproduced; commenters' questions are never shown verbatim.

## Free-tier facts (verify before relying on them)

- Embeddings: the daily free quota was observed to run out after roughly 1,200 embedding requests (the API answered
  HTTP 429 with a retry delay of about 13 hours). The official numbers must be confirmed from Google's documentation
  and then written into `gate.config.ts` (community-reported: RPM 100, TPM 30k, RPD 1,000; daily reset at midnight Pacific).
  **Test calls count against the same quota.**
- Supabase Free: 500 MB database, projects pause after about a week of low activity.

## Decisions log

- **Embedding model: `gemini-embedding-001`, 768 dimensions** (HNSW needs 2000 or fewer). Benchmark on the real corpus
  (find a document from its own summary line, 150 documents, 100 queries): Recall@1 0.92 vs 0.87, MRR 0.939 vs 0.901
  against `gemini-embedding-2`, which ignores task types. Small sample, so the gap is indicative. Document and query
  task types are used; vectors are normalized by the script.
- **Variety-name ranking boost** exists (`settings.search.weights.entity`) but is **OFF (0)**. With the sheet tags only,
  every non-zero weight demoted a good answer. After adding text-derived tags: weight 0.1 changes nothing on the
  Stage 6 list, and 0.3 and above still lose a baseline top-3 document («розтріскування Lapins»). Keep it off unless a
  future test shows zero regressions *and* a gain. Typos are handled by edit-distance expansion of synonyms instead.
- **Ranking tuning deferred (2026-12-04).** Search quality is good enough for now; candidate fixes (all-terms FTS tier, vector
  weight 0.6/0.8, entity-aware boost) wait until the database has more sources/crops. The graded eval set and the
  baseline are the reference for that work (see Search quality eval).
- **ВСЛ-2.2 is a separate rootstock** from ВСЛ-2 (the channel's own reply says so); never a spelling variant.
- **Synonyms** mean the same thing under different spellings. Broader/narrower terms (class → member) are not synonyms; a
  `broader_term` relation may come later.
- **Validation library: zod 4 (MIT)**, owner decision 2026-12-04: one schema set gives runtime validation in `ask` and
  in the browser, plus the JSON Schema for the model's structured output. Cost: about 30 KB gzip in the web bundle once
  the answer page uses it (measured with esbuild on `validate.ts`).
- `handbook.md` of source #1 was written by the owner with an AI assistant from the same data: it only seeds the
  `disputes` table and is never AI evidence.

## Script reference

| Command | Purpose |
|---|---|
| `npm run source:prepare -- <id>` | adapter + quality report (no DB access) |
| `npm run source:import -- <id> [--dry-run]` | idempotent import into Supabase |
| `npm run source:embed -- <id> [--dry-run] [--embed-only] [--apply-only] [--allow-partial]` | embeddings |
| `npm run source:synonyms -- <id>` | writes `synonym-candidates.csv` and `synonym-review.csv` |
| `npm run backup [-- --keep N]` | logical backup to `data/backups/` |
| `npm run eval [-- --compare <baseline.json>] [-- --save --label <text>]` | graded search-quality eval on `eval/queries.json` (live DB, cached query vectors) |
| `npm run check:forbidden` | secrets/data scan (also runs as the pre-commit hook) |
| `npx supabase db push --remote [--dry-run]` | apply migrations (always `--dry-run` first) |
