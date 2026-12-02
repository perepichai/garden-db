-- Garden-db core schema (Stage 1, part 1)
-- Sources, vocabularies (crops, categories, synonyms), media items (videos),
-- documents, disputes. Sources and crops are DATA, not code.
--
-- Security model (public repo, public anon key):
--   * RLS enabled on every table; hidden sources/documents are invisible to anon.
--   * Auto-grant is OFF on this project: every grant below is explicit.
--   * anon gets COLUMN-level SELECT only. Full texts (text_original, text_clean,
--     question, key_facts, fts) are NOT readable through the Data API; the public
--     sees snippets via search functions (next migration), summaries and links.
--   * Internal tables (ai_log, rate_limits) come later and get no anon grants.

-- ---------------------------------------------------------------- extensions
create extension if not exists pg_trgm  with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists vector   with schema extensions;

-- ------------------------------------------------------------------ helpers
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ------------------------------------------------------------------ sources
create table public.sources (
  id                  text primary key check (id ~ '^[a-z0-9][a-z0-9_-]*$'),
  name                text not null,
  type                text not null check (type in ('youtube_channel', 'website', 'article', 'book', 'other')),
  url                 text,
  language            text[] not null default '{}',
  crops               text[] not null default '{}',
  attribution_text    text,
  permission_status   text not null default 'unknown'
                        check (permission_status in ('unknown', 'requested', 'granted', 'denied')),
  collected_at        date,
  is_hidden           boolean not null default false,
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
comment on table public.sources is 'Source registry. Hiding a source removes all its documents from search and AI.';

create trigger sources_set_updated_at before update on public.sources
  for each row execute function public.set_updated_at();

-- -------------------------------------------------------------- vocabularies
create table public.crops (
  slug        text primary key check (slug ~ '^[a-z0-9][a-z0-9_]*$'),
  label_uk    text not null,
  label_ru    text not null,
  sort_order  integer not null default 0,
  is_active   boolean not null default true
);

create table public.categories (
  slug        text primary key check (slug ~ '^[a-z0-9][a-z0-9_]*$'),
  label_uk    text not null,
  label_ru    text not null,
  sort_order  integer not null default 0
);

-- One row per canonical entity; `variants` holds spellings in any script
-- (Cyrillic/Latin/technical), stored lower-case. Optionally scoped to a crop.
create table public.synonyms (
  id           bigint generated always as identity primary key,
  entity_type  text not null check (entity_type in ('variety', 'rootstock', 'product', 'term')),
  canonical    text not null,
  variants     text[] not null default '{}',
  crop         text references public.crops (slug) on update cascade on delete set null,
  created_at   timestamptz not null default now()
);
create unique index synonyms_entity_canonical_crop_uidx
  on public.synonyms (entity_type, canonical, coalesce(crop, ''));
create index synonyms_crop_idx on public.synonyms (crop);
create index synonyms_variants_gin_idx on public.synonyms using gin (variants);

-- -------------------------------------------------------- media items (videos)
create table public.videos (
  id               bigint generated always as identity primary key,
  source_id        text not null references public.sources (id) on update cascade on delete cascade,
  source_media_id  text not null,                 -- e.g. video number or YouTube id
  title            text,
  url              text,
  kind             text not null default 'video',  -- video | short | page | ...
  published_at     date,
  is_hidden        boolean not null default false,
  meta             jsonb not null default '{}',    -- adapter-specific extras (internal)
  created_at       timestamptz not null default now(),
  unique (source_id, source_media_id)
);

-- ---------------------------------------------------------------- documents
create table public.documents (
  id                 bigint generated always as identity primary key,
  source_id          text not null references public.sources (id) on update cascade on delete cascade,
  source_doc_id      text,                          -- id inside the source (e.g. row no)
  doc_type           text not null,                 -- answer | transcript | article | note | ...
  question           text,
  text_original      text not null,
  text_clean         text not null,
  key_facts          text,
  crops              text[] not null default '{}',
  categories         text[] not null default '{}',
  varieties          text[] not null default '{}',
  rootstocks         text[] not null default '{}',
  terms              text[] not null default '{}',
  language           text not null default 'ru',
  fts_config         regconfig not null default 'russian',
  media_id           bigint references public.videos (id) on delete set null,
  url                text,
  timestamp_start    integer check (timestamp_start >= 0),
  timestamp_end      integer check (timestamp_end >= 0),
  date               date,
  date_approx        boolean not null default false,  -- source gives only month (≈MM.YYYY)
  speaker            text,
  content_hash       text not null,
  is_hidden          boolean not null default false,
  embedding_model    text,
  embedding_version  text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (timestamp_end is null or timestamp_start is null or timestamp_end >= timestamp_start),
  -- full-text vector; weights: question A, key facts B, text C
  fts tsvector generated always as (
    setweight(to_tsvector(fts_config, coalesce(question, '')),  'A') ||
    setweight(to_tsvector(fts_config, coalesce(key_facts, '')), 'B') ||
    setweight(to_tsvector(fts_config, coalesce(text_clean, '')), 'C')
  ) stored,
  -- idempotent re-import key
  unique (source_id, content_hash)
);
comment on column public.documents.fts_config is 'Text search config per document language (russian now; simple for uk until a better one exists).';

create trigger documents_set_updated_at before update on public.documents
  for each row execute function public.set_updated_at();

-- indexes (foreign keys + filters + search)
create index documents_media_ts_idx    on public.documents (media_id, timestamp_start);
create index documents_source_type_idx on public.documents (source_id, doc_type);
create index documents_date_idx        on public.documents (date);
create index documents_crops_gin_idx       on public.documents using gin (crops);
create index documents_categories_gin_idx  on public.documents using gin (categories);
create index documents_varieties_gin_idx   on public.documents using gin (varieties);
create index documents_rootstocks_gin_idx  on public.documents using gin (rootstocks);
create index documents_terms_gin_idx       on public.documents using gin (terms);
create index documents_fts_gin_idx         on public.documents using gin (fts);
create index documents_text_trgm_idx      on public.documents using gin (text_clean extensions.gin_trgm_ops);

-- ----------------------------------------------------------------- disputes
create table public.disputes (
  id          bigint generated always as identity primary key,
  topic       text not null,
  crop        text references public.crops (slug) on update cascade on delete set null,
  versions    jsonb not null default '[]',   -- [{ "position": "...", "source_id": "...", "note": "..." }]
  status      text not null default 'open' check (status in ('open', 'resolved')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index disputes_crop_idx on public.disputes (crop);
create trigger disputes_set_updated_at before update on public.disputes
  for each row execute function public.set_updated_at();

create table public.dispute_documents (
  dispute_id   bigint not null references public.disputes (id) on delete cascade,
  document_id  bigint not null references public.documents (id) on delete cascade,
  primary key (dispute_id, document_id)
);
create index dispute_documents_document_idx on public.dispute_documents (document_id);

-- ---------------------------------------------------------- RLS + privileges
alter table public.sources           enable row level security;
alter table public.crops             enable row level security;
alter table public.categories        enable row level security;
alter table public.synonyms          enable row level security;
alter table public.videos            enable row level security;
alter table public.documents         enable row level security;
alter table public.disputes          enable row level security;
alter table public.dispute_documents enable row level security;

-- Start from nothing, then grant explicitly.
revoke all on public.sources, public.crops, public.categories, public.synonyms,
              public.videos, public.documents, public.disputes, public.dispute_documents
  from anon, authenticated;

-- Column-level grants: no full texts, no internal notes.
grant select (id, name, type, url, language, crops, attribution_text, collected_at, is_hidden)
  on public.sources to anon, authenticated;
grant select on public.crops, public.categories, public.synonyms
  to anon, authenticated;
grant select (id, source_id, source_media_id, title, url, kind, published_at, is_hidden)
  on public.videos to anon, authenticated;
grant select (id, source_id, source_doc_id, doc_type, crops, categories, varieties,
              rootstocks, terms, language, media_id, url, timestamp_start, timestamp_end,
              date, date_approx, speaker, is_hidden)
  on public.documents to anon, authenticated;
grant select on public.disputes, public.dispute_documents to anon, authenticated;

-- Policies (read-only; writes only via service role / migrations).
create policy sources_read on public.sources
  for select to anon, authenticated
  using (not is_hidden);

create policy crops_read on public.crops
  for select to anon, authenticated using (true);

create policy categories_read on public.categories
  for select to anon, authenticated using (true);

create policy synonyms_read on public.synonyms
  for select to anon, authenticated using (true);

create policy videos_read on public.videos
  for select to anon, authenticated
  using (
    not is_hidden
    and exists (select 1 from public.sources s where s.id = videos.source_id and not s.is_hidden)
  );

create policy documents_read on public.documents
  for select to anon, authenticated
  using (
    not is_hidden
    and exists (select 1 from public.sources s where s.id = documents.source_id and not s.is_hidden)
  );

create policy disputes_read on public.disputes
  for select to anon, authenticated using (true);

create policy dispute_documents_read on public.dispute_documents
  for select to anon, authenticated
  using (
    exists (select 1 from public.documents d
            join public.sources s on s.id = d.source_id
            where d.id = dispute_documents.document_id and not d.is_hidden and not s.is_hidden)
  );
