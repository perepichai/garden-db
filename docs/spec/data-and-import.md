# Sources, import and data model (Stage 1)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

## Sources and input data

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

## Local environment and pipeline

- Install: Git, Node.js LTS, Angular CLI, Supabase CLI. Docker — only if needed for certain CLI commands or a local Supabase copy (check and tell me). Ollama — optional, for generating summaries without limits. Scripts — TypeScript.
- Structure: `data/<source_id>/` (gitignored) · `sources/<source_id>.config.ts` · `scripts/` (import/<adapter>, prepare, embed, summaries) · `supabase/` (migrations, functions/ask) · `web/` (Angular) · `.github/workflows` · `.env` (gitignored).
- Pipeline per source: prepare (adapter) → quality report → import → embed → summaries; supabase db push; supabase secrets set; supabase functions deploy ask. Re-running for one source must not affect other sources.
- Idempotency (re-runs update, never duplicate): a record is keyed by source_id + source_doc_id, a stable id taken from the source (YouTube comment id for replies; video id + start second for transcript fragments; media items by YouTube video id, never by row number). content_hash is used only for change detection: a re-import updates a record, and re-embeds it, when its hash changes. Records with identical text are separate records; when building AI context, dedupe identical content_hash values (keep the first, cite both). A checkpoint after every step, resume after interruption (power/internet outages), data and embedding versions are recorded.
- Recovery: raw data + embeddings cache + migrations + source configs allow fully rebuilding the database (the Free plan has no backups); describe this in the README, including «how to add a new source».

## Stage 1. Data model and source #1 import

1. documents: id, source_id, source_doc_id, doc_type (answer | transcript | article | note | …), question, text_clean, key_facts, crops[], categories[] (slugs), varieties[], rootstocks[], terms[], language, media_id, url, timestamp_start, timestamp_end, date, speaker_roles[] (roles only: author | nursery_channel | nursery_staff | garden_owner | guest | other | unknown; never a name or a region), content_hash, is_hidden, embedding_model, embedding_version. Different doc types are separate records — do not merge them. **`text_original` is NOT stored in the database** (data minimization): the raw text lives only in the local `data/` files (gitignored, backed up privately); the database holds only the scrubbed `text_clean`; `content_hash` is computed at prepare time from the raw text and is used for change detection only.
2. Entity normalization and synonyms, Cyrillic/Latin/technical names (seed from source #1): Summit/Саммит/Самміт, Lapins/Лапинс/Лапінс, Sweetheart/Свитхарт/Sweet Heart, Staccato/Стаккато, Folfer/Фолфер, ВСЛ-2/ВСЛ2/VSL-2 (NOT «ВСЛ 2.2»: ВСЛ-2.2 is a separately selected and registered rootstock per the channel's own reply, so it is its own entity, never a spelling of ВСЛ-2), кербовка/кирбовка/кербування, калий/калій/K2O/сульфат калия, etc.
3. Source #1 known defects: map «Подпитка и удобрения» to fertilizing; remove service notes such as «(не в плейлисте?)».
4. disputes: see [disputes.md](disputes.md).
5. **Quality report before import** (per source): unknown/missing columns, duplicates (within and across sources), empty records, broken links, invalid timestamps, normalization errors, unmapped categories/crops, suspected personal data, records without context, contradictions + synonym candidates. Wait for my OK before importing.
6. Embeddings: Gemini multilingual embedding model (Free); the same model for documents and queries; pauses within rate limits; skip already indexed records.
