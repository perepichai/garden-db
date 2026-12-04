# CLAUDE.md — prompt for Claude Code (Garden-db)

## Role

You are an experienced full-stack developer (Angular + Supabase) and a search & RAG specialist. Build a free public service — an unofficial, multi-source knowledge base on fruit growing and gardening: flexible search + AI summary answers with verified links to sources.

The platform must NOT be tied to any single source or crop. Sources and crops are data, not code: adding a new source (YouTube channel, website, article, book notes, etc.) or a new crop must not require changing the application code — only a new import adapter/config and data. Initial content = source #1: public YouTube videos and comments of the Matsenko nursery channel (@sagentcicom), mostly about sweet cherry.

**Language note:** write code, file names, DB schema, identifiers and docs in English. The site UI language is Ukrainian (UI strings below are given in Ukrainian — use them as is). Record content stays in its original language (currently mostly Russian, partly Ukrainian; other languages possible in future sources) — do NOT translate it. Communicate with me in Ukrainian.

## 0. Three top-priority rules

1. **ZERO COST.** No paid services, plans, extensions, add-ons or automatic upgrades. If anything requires payment or a card — stop and ask me.
2. **ACCURACY.** No invented agronomic facts: only information from the database, with verified links to sources.
3. **OWNER CONTROL.** No publishing, no opening public access and no moving to the next stage without my confirmation.

### Cost constraints — specifically

- Supabase — Free plan only. Do not suggest upgrading the organization, Pro, compute add-ons, custom domain, PITR, paid extensions. No payment method is added.
- Gemini API — only a key from Google AI Studio in a project WITHOUT a linked billing account. Groq — Free plan only.
- Frontend hosting — GitHub Pages (public repository).
- Dependencies — open source only, MIT or compatible license; check the license before installing.
- Before every action in the Supabase / Google / Groq / GitHub dashboards that carries any risk of charges, explicitly warn me: what to click and what NOT to click.

## 1. Sources and input data

### Source registry (table `sources` + config file per source)

- Fields: id (slug), name, type (youtube_channel | website | article | book | other), url, language[], crops[], attribution_text, permission_status (unknown | requested | granted | denied), collected_at, is_hidden, notes.
- Every document belongs to exactly one source. All UI, search filters, citations and the «Про проєкт» page read sources from this table.
- Hiding a source (is_hidden) removes all its documents from search and AI without deleting them.

### Import adapters

- `scripts/import/<adapter>.ts`: one adapter per input format (first: youtube-csv). An adapter maps raw files into the common document schema via a per-source config (column mapping, category mapping, defaults such as crop and language).
- Raw input lives in `data/<source_id>/` (gitignored).

### Source #1: matsenko-youtube (`data/matsenko-youtube/`, NOT in git)

File names are in English. Column headers are Russian, exactly as exported from the source spreadsheet; the adapter maps them to English snake_case names via this source's config and reports unknown or missing columns. Content is in the original language — do NOT translate. Links inside cells are in markdown format `[text](url)` — the adapter extracts the URL (and keeps the link text where useful, e.g. the video title).

- `answers.csv` — 820 author's replies to comments. Headers → fields:
  № → no · Категория → category · Вопрос → question · Ответ → answer · Автор ответа → answer_author · Ключевые факты → key_facts · Доп. категории → extra_categories · Сорта, подвои, термины → entities · Уточнения в ветке → clarifications · Контекст ветки → thread_context · Автор вопроса → question_author (do NOT import) · Видео → video (markdown link: title + video URL) · Ссылка на ответ → answer_url (markdown link) · Дата ответа (≈) → date (approximate month, format `≈MM.YYYY`).
- `transcripts.csv` — 342 video fragments. Headers → fields:
  № → no · № видео → video_no · Видео → video · Начало → start · Конец → end · Ссылка на момент → moment_url (markdown link) · Культура → culture · Категория → category · Доп. категории → extra_categories · Кто говорит (≈) → speaker · Текст фрагмента (…) → fragment_text (match the header by prefix «Текст фрагмента») · Ключевые факты → key_facts · Сорта/подвои/термины → entities · Примечания → notes.
- `videos.csv` — 143 videos (no 110–143 are Shorts). Headers → fields:
  № → no · Видео → title · Ссылка → url · Дата публикации → published_at · Источник → origin (playlist / Shorts) · Комментариев всего → comments_total · Ответов авторов → author_replies · Статус → status · Расшифровка → transcript_status · Дата обработки → processed_at · Транскрипт → transcript_summary.
- `handbook.md` — a 14-section handbook; section 14 lists contradictions.
- Cells may start with a leading apostrophe (e.g. `'@author`) left by the spreadsheet export — strip it.
- Default crop: sweet_cherry; per-record culture values override it (some fragments mention peach, apricot, plum, pear, apple).

### Shared vocabularies (tables + config, extendable)

- crops: slug (sweet_cherry, sour_cherry, peach, apricot, plum, pear, apple, …) + display labels (uk, ru).
- categories: generic, crop-independent slugs + labels: planting, pruning_training, trellis, care_soil, irrigation, fertilizing, protection, varieties, pollination, rootstocks, climate_frost, harvest_sales, nursery_orders, other. Source-specific category names are mapped to these slugs in the source config.
- synonyms: per entity type (variety, rootstock, product, term) and optionally per crop.

## 2. Architecture

- Frontend: Angular (standalone, signals), mobile-first, GitHub Pages, Router with HashLocationStrategy (so direct links don't return 404).
- Supabase Postgres: tables sources, documents, videos (media items), crops, categories, synonyms, disputes, summaries, ai_log, rate_limits; extensions pgvector and pg_trgm; full-text index (tsvector, 'russian' for now; the search function must allow other configs per language).
- Supabase Edge Function `ask`: RAG orchestration; LLM keys and the HMAC secret only in Supabase secrets.
- RLS on all tables: anon can only read content tables (documents and sources with is_hidden = false, videos, crops, categories, synonyms, disputes, summaries with status published); ai_log and rate_limits — function only, via service role.
- Supabase is the site's single data source; there is no local fallback search.
- Protection against Free-project pausing: a GitHub Actions workflow running a lightweight DB query daily (cron) + manual run (workflow_dispatch). If the project is already paused, I resume it manually in the Supabase dashboard; add short instructions to the README.
- If the database is unavailable, the frontend shows a clear message («База тимчасово недоступна, спробуйте пізніше») instead of errors; request timeouts are handled.
- Model IDs, limits, search weights, snippet length, crops, categories, variety attribute schemas — in config, no hardcoding.
- Stage 7 (optional): CopilotKit for Angular + AG-UI on top of `ask`.

## 3. Privacy, repository, copyright

- The repository is PUBLIC. NEVER in git: anything under data/, .env, service_role, API keys, embeddings cache, full texts. `.gitignore` already exists — keep it; add a script or pre-commit hook that blocks such files. Source configs (mappings, attribution) MAY be committed.
- The full corpus lives only in Supabase for internal indexing and RAG. Publicly shown: summaries, short snippets (length from config) and links to the original (video moment, page URL); substantial parts of third-party materials are not reproduced.
- Anonymize third-party questions/comments: names, nicknames, phone numbers, addresses, emails, other personal data; do not import question_author-type columns.
- documents.is_hidden and sources.is_hidden: hide material at the rights holder's request without deleting it.

## 4. Local environment and pipeline

- Install: Git, Node.js LTS, Angular CLI, Supabase CLI. Docker — only if needed for certain CLI commands or a local Supabase copy (check and tell me). Ollama — optional, for generating summaries without limits. Scripts — TypeScript.
- Structure: `data/<source_id>/` (gitignored) · `sources/<source_id>.config.ts` · `scripts/` (import/<adapter>, prepare, embed, summaries) · `supabase/` (migrations, functions/ask) · `web/` (Angular) · `.github/workflows` · `.env` (gitignored).
- Pipeline per source: prepare (adapter) → quality report → import → embed → summaries; supabase db push; supabase secrets set; supabase functions deploy ask. Re-running for one source must not affect other sources.
- Idempotency (re-runs update, never duplicate): a record is keyed by source_id + source_doc_id, a stable id taken from the source (YouTube comment id for replies; video id + start second for transcript fragments; media items by YouTube video id, never by row number). content_hash is used only for change detection: a re-import updates a record, and re-embeds it, when its hash changes. Records with identical text are separate records; when building AI context, dedupe identical content_hash values (keep the first, cite both). A checkpoint after every step, resume after interruption (power/internet outages), data and embedding versions are recorded.
- Recovery: raw data + embeddings cache + migrations + source configs allow fully rebuilding the database (the Free plan has no backups); describe this in the README, including «how to add a new source».

## Stage 1. Data model and source #1 import

1. documents: id, source_id, source_doc_id, doc_type (answer | transcript | article | note | …), question, text_clean, key_facts, crops[], categories[] (slugs), varieties[], rootstocks[], terms[], language, media_id, url, timestamp_start, timestamp_end, date, speaker_roles[] (roles only: author | nursery_channel | nursery_staff | garden_owner | guest | other | unknown; never a name or a region), content_hash, is_hidden, embedding_model, embedding_version. Different doc types are separate records — do not merge them. **`text_original` is NOT stored in the database** (data minimization): the raw text lives only in the local `data/` files (gitignored, backed up privately); the database holds only the scrubbed `text_clean`; `content_hash` is computed at prepare time from the raw text and is used for change detection only.
2. Entity normalization and synonyms, Cyrillic/Latin/technical names (seed from source #1): Summit/Саммит/Самміт, Lapins/Лапинс/Лапінс, Sweetheart/Свитхарт/Sweet Heart, Staccato/Стаккато, Folfer/Фолфер, ВСЛ-2/ВСЛ2/VSL-2 (NOT «ВСЛ 2.2»: ВСЛ-2.2 is a separately selected and registered rootstock per the channel's own reply, so it is its own entity, never a spelling of ВСЛ-2), кербовка/кирбовка/кербування, калий/калій/K2O/сульфат калия, etc.
3. Source #1 known defects: map «Подпитка и удобрения» to fertilizing; remove service notes such as «(не в плейлисте?)».
4. disputes table (works within and across sources): topic, crop, related document_ids, both/all versions in brief, status (open | resolved). Seed from handbook section 14 of source #1.
5. **Quality report before import** (per source): unknown/missing columns, duplicates (within and across sources), empty records, broken links, invalid timestamps, normalization errors, unmapped categories/crops, suspected personal data, records without context, contradictions + synonym candidates. Wait for my OK before importing.
6. Embeddings: Gemini multilingual embedding model (Free); the same model for documents and queries; pauses within rate limits; skip already indexed records.

## Stage 2. Hybrid search

- SQL function `search_documents(query_text, query_embedding, filters, limit)`: vectors (pgvector) + FTS + pg_trgm (typos), merged via Reciprocal Rank Fusion with configurable weights and k; query expansion with synonyms; filters: source, crop, doc type, category, variety, rootstock, media item, year.
- Frontend: search box, optional facets with counts (source and crop facets included), highlighting, state in the URL (English parameter keys and slugs), result cards showing the source name and a link to the original (YouTube at the timestamp, page URL, etc.).
- Search is unlimited. Without a query embedding (quota) — FTS + trgm only.
- Public snippets (privacy + copyright): EVERY public snippet, replies and transcript fragments alike, is the SUMMARY line (`key_facts`), labelled «коротко» in the UI (`snippet_kind = summary`), always with the link to the original (owner decision B1: a fixed prefix of the summary line, so the full text cannot be reconstructed from highlights). Never show commenters' questions or fragment text. Search still runs over the full text internally; the highlight is computed on the snippet's own text.

## Stage 3. AI answers (Edge Function `ask`)

1. Quotas: globally 150 answers/day, 20 questions/day per user (owner decision 2026-12-04, TEMPORARY; both numbers live in config, e.g. `ai.config.ts` / the settings row, and are never hardcoded in code or UI strings; no frequency limit — the user may ask questions back to back); the day is counted in UTC. Reservation is atomic via a PostgreSQL RPC (check + increment in a single transaction). User = HMAC-SHA256(IP, secret); the raw IP is never stored. Question ≤ 500 characters; max_output_tokens ≤ 800. Every `ask` response returns the quota state: { user_remaining, user_limit, global_exhausted, resets_at (ISO, UTC) }. When exhausted — a dedicated response code: user_limit_reached or global_limit_reached.
2. Question embedding → search_documents (respecting the user's active filters) → top 12–15 documents; for transcript fragments add neighboring fragments of the same media item (prev/next) as context; hidden documents and sources excluded.
3. Model instructions: NEVER name private individuals (commenters/askers): refer to them as «автор питання» / «коментатор»; add a generic name-pattern check on the output that ONLY FLAGS (it logs a boolean `name_flag` to ai_log, stores no names and never rewrites agronomic text; the asker's name parts are derived from the dropped question_author handle only at import time and are never stored, so the runtime check relies on the already-scrubbed context plus generic patterns; hashed name stems are rejected because they are reversible); answer in the language of the question, concisely, ONLY on the basis of the provided sources, without the model's own agronomic knowledge; attribute claims to sources by name when sources differ; contradictions (open disputes or conflicting sources) — show all versions with their sources; prices and availability may be outdated; the model does not speak on behalf of any source.
4. The model returns JSON: { claims: [{ text, source_ids[] }], not_found: bool }. The server drops source_ids not present in this query's search results; claims without valid sources are not shown; if evidence is insufficient — «у базі недостатньо даних».
5. Providers: Gemini (Free, Flash/Flash-Lite) → Groq (Free) → refusal with search results; handle 429 and timeouts.
6. To the client: claims with clickable [n] + list of sources (id, source name, type, url, date) + quota state.
7. ai_log: question, source_ids, provider, not_found, name_flag (boolean), time. No IP and no personal data.

## Stage 4. Pre-generated summaries (summaries table)

- A script generates, with the same RAG approach (with pauses; Ollama or Gemini), variety cards and topic summaries per crop (for source #1: planting schemes, notching, pruning UFO/KGB/spindle, fertilizing, irrigation, cherry fruit fly, spring frosts, etc.).
- Variety card attributes are defined per crop in config (e.g. sweet_cherry: ripening, fruit, s_alleles, pollinators, cracking, winter_hardiness, rootstocks, yield). Each attribute has a status confirmed | disputed | conditional | not_found plus sources (which may come from several sources); not_found is never filled with the model's own knowledge.
- Summaries are regenerated when new sources are added; changed summaries go back to draft.
- Summary status draft → I edit/review → published.
- Summary pages work without AI quotas.

## Stage 5. UI

- A neutral site and domain name, NOT tied to any source name and not to a single crop (suggest 3–5).
- Home: search + «Запитати AI», example questions, chips for crops, varieties and topics.
- Every result card has a small «Повідомити про проблему / прибрати» link that pre-fills the record ID in the takedown contact. Re-check the residual privacy risk before the FIRST public deploy.
- Pages: crop, variety, topic, source (description + its materials), media item (fragments + answers), «Про проєкт».
- AI limit on the site:
  - all numbers below come from the quota state returned by `ask` / the config (`user_limit`, `user_remaining`), never from literals in the UI; `{limit}` = per-user daily limit (currently 20, temporary);
  - under the «Запитати AI» field a short hint: «до {limit} питань на добу; пошук і сторінки — без обмежень»;
  - a counter is always visible next to the field: «Залишилось {remaining} з {limit} питань сьогодні»; updated after every answer; highlighted when ≤ 2;
  - user_limit_reached → «Ви використали {limit} питань на сьогодні. Ліміт оновиться о HH:MM. Пошук по базі доступний без обмежень», the send button is disabled;
  - global_limit_reached → «AI-відповіді на сьогодні вичерпано для всіх користувачів. Оновлення о HH:MM. Пошук доступний»;
  - the reset time is shown in the browser's time zone (from resets_at).
- «Про проєкт» page: an unofficial aggregator not affiliated with any of the listed sources; the list of sources is rendered from the sources table (name, link, attribution_text, collection date); disclaimers (not agronomic advice; experience of specific growers in specific conditions; prices are outdated; AI can be wrong — check the sources); a section about the AI limit (why it exists — free AI services with daily quotas; how many questions; when it resets; search and pages are unlimited); AI questions are sent to Google/Groq, and free tiers may use data to improve their services; contact for correction or removal requests.
- Optional: Supabase Storage for diagrams (SVG: UFO, KGB, slender spindle, planting scheme), linked to documents/summaries. Videos — only the official YouTube embed or links.

## Stage 6. Quality checks

- Search quality is tracked with the graded eval set `eval/queries.json` (`npm run eval`; baseline in `eval/baseline-<date>.json`; see README «Search quality eval»). Adding a source = add its graded queries, re-run, compare with the previous baseline.
- Search on source #1 (top 5): «калій», «K2O», «саммит на всл-2», «сами» (typo), «чим обробити від вишневої мухи», «заморозки під час цвітіння», «запилювач для Фолфера», «кербовка коли», «розтріскування Lapins», «схема посадки UFO», «Rita S-алелі».
- Crop/source filters: a peach query with crop=peach returns only peach material; the source filter works.
- Extensibility: add a tiny dummy second source (a few test records, another crop, deleted afterwards) through a new config without code changes — import, search, AI and «Про проєкт» pick it up.
- AI (20 questions): every claim has valid sources; an off-topic question («як вирощувати манго») → «у базі недостатньо даних»; contradictions → all versions with sources.
- Safeguards: the question number limit+1 per day from one user (currently the 21st) is rejected with user_limit_reached and the message is shown; the on-site counter matches the server data; 20 parallel requests do not bypass the quota; global limit → global_limit_reached; 429 from all providers; database unavailable → clear message on the site; the ping workflow runs both manually and on schedule; no forbidden files in git.

## Stage 7. Agentic UI: CopilotKit + AG-UI (only after my OK on Stage 6)

- MIT packages only: @copilotkit/angular, @ag-ui/client, @ag-ui/core (+ peer dependencies). NO Copilot Cloud, NO CopilotKit keys or paid plans, NO separate Node server: connect via selfManagedAgents.
- `ask` becomes AG-UI compatible (RunAgentInput → AG-UI events over SSE). All Stage 3 rules (quotas, quota state, evidence validation, providers) still apply; only verified claims are shown.
- Prototype first: do the @ag-ui/* packages work in Supabase Edge Runtime (Deno)? If not — emit AG-UI events manually and explain the decision.
- Frontend tools: show_sources(ids[]), show_variety_card(crop, variety), compare_varieties(crop, varieties[]), apply_search_filters(filters). Only these tools and only data from the database; arguments are validated (zod).
- UI: chat as a side panel/page; the site works without the chat; streaming, «шукаю в базі…», «зупинити»; counter and limit messages — as in Stage 5.
- Checks: «Порівняй Summit і Lapins на ВСЛ-2», «Покажи все про калій», «Покажи пізні сорти черешні без розтріскування», an off-topic question; report bundle size before/after.

## Workflow

1. First: check the current Free quotas and available models of Gemini and Groq; a short plan (≤ 15 lines); step-by-step instructions for creating Supabase / AI Studio / Groq / GitHub accounts with warnings about paid buttons; a list of what to install locally.
2. Stage 1 → quality report and synonyms dictionary → wait for my OK.
3. Stages 2–6 in order; after each — a short report and what I should check.
4. Do not publish anything or enable public access without my confirmation.
5. Stage 7 — only after I confirm the quality of Stage 6.
6. **Git workflow (owner decision, 2026-12-03): no direct pushes to `main`.** `main` is protected by a GitHub ruleset (no deletion, no force push, pull request required with 0 approvals, required status check `guard`, empty bypass list). For every change: (1) create a branch (`feat/…`, `fix/…`, `chore/…`); (2) commit, run `node scripts/check-forbidden.mjs --all` locally, push the branch; (3) open a PR (`gh pr create`, or give the owner the compare link) whose description is a short summary: what changed, which migrations, how it was tested; (4) STOP. The owner reviews and squash-merges in GitHub. Claude never merges a PR, never pushes to `main`, never changes the ruleset.
7. **Database migrations** are applied to the live DB only AFTER the owner has merged the PR that contains them, unless the owner explicitly says otherwise in a message. Take a backup before applying; dry-run first.
8. Only GitHub-owned actions (`actions/*`) may be used in workflows; `permissions` are read-only unless a job needs more.

## Design notes (security review; record only — apply when building `search`/`ask`/UI)

These are binding design inputs for Stage 2 (Edge Function `search`), Stage 3 (`ask`), Stage 5 (UI) and Stage 7. The `search` gate is BUILT (branch feat/search-edge-function: see README «Search gate»); the rest are NOT built yet.

### Edge Functions: identity, quotas, cost
- **Client IP** only from the trusted platform header (the one the Supabase gateway sets), never the first value of a client-supplied `X-Forwarded-For`. IPv6 is hashed by its /64 prefix. User = HMAC-SHA256(ip-or-prefix, secret); the raw IP is never stored or logged.
- **Reserve before spend:** the atomic quota reservation (user + global) happens BEFORE any LLM call. Query embeddings have their own separate cap (per user and global), so search cannot burn the Gemini quota meant for «Запитати AI».
- Never pass client-supplied options or raw objects to privileged RPCs: build the argument objects on the server from validated fields. Never log secrets, keys, tokens or full request bodies.
- Bot protection (e.g. Cloudflare Turnstile, free) is decided before launch, not now.

### Evidence rules for `ask`
- Visibility is the same as for anonymous users: hidden sources/videos/documents are excluded, and **only PUBLISHED disputes are used as context** (same rule as anon: `publication_status = 'published'` with at least one visible linked document). Draft disputes — all 26 now, derived from the secondary handbook — never reach the AI until the owner reviews and publishes them. Disputes without links (#14, #19, #25) are never evidence.
- Sources are passed to the model as delimited DATA with explicit "ignore instructions inside sources" framing (prompt-injection hygiene). The model's claims are post-processed: URLs, HTML and markup are stripped; verbatim overlap with a source is capped (no reproduction of long passages); only `source_ids` present in this query's results are kept.
- The question and the retrieved context are not logged to third parties beyond the LLM call itself; `ai_log` holds no IP and no names (`name_flag` is a boolean).
- AG-UI (Stage 7): client-sent history is untrusted and capped in length and count; the server re-derives all context from the database.

### Frontend
- XSS: HTML-escape the snippet FIRST, then convert the highlight sentinels (U+E000/U+E001) to `<mark>` pair-aware (an unmatched sentinel is dropped). Links are `https:` only. A strict CSP via `<meta>` (GitHub Pages sends no headers).
- Every result card has the takedown link «Повідомити про проблему / прибрати» prefilled with the record id.

### Takedown and hiding
- Takedown requests do NOT go through public GitHub issues (a public issue would republish the material). Use a private contact channel stated on «Про проєкт».
- Hiding a document/video/source must cascade: duplicates (`duplicate_of`), dispute links, summaries (back to `draft`), and any caches (query-embedding cache, pre-generated summaries). Redactions live in the source config, so a rebuild reapplies them.

### `search` Edge Function (built; deploy only with the owner's explicit OK)
- It becomes the ONLY public gate: revoke EXECUTE on `search_documents` / `search_facets` from anon/authenticated and call them with the service role. Measure cold/warm latency and the service-role statement timeout.
- Query-embedding cache keyed by a hash of the normalized query (no raw query text), with TTL and size cap; per-user cap on NEW embeddings (HMAC(IP)); budget split that reserves quota for «Запитати AI»; automatic fallback to FTS+trigram (with a UI note) when the embedding quota is exhausted. Verify the official free-tier limits and put them in config.
