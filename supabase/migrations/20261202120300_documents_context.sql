-- Stage 1 data-model additions found while preparing source #1.
-- documents is empty at this point, so reshaping columns is safe. None of the new
-- columns is granted to anon (internal; public reads go through search functions).

-- 1) Thread context / editor notes. Added to the full-text vector with the lowest
--    weight so questions that only appear in a comment thread still find the answer.
alter table public.documents add column context text;

-- 2) Replies that carry no information on their own (very short answer + empty/vague
--    question): searchable, but excluded from AI context.
alter table public.documents add column low_info boolean not null default false;

-- 2b) Record identity. A record is identified by (source_id, source_doc_id): a stable id from the
--     source (reply = YouTube comment id, fragment = video id + start second). Two comments with
--     identical text are two records. content_hash is for change detection only (re-embed / update
--     when the text changes), so it is no longer unique. legacy_no keeps the source's row number
--     (handbook references like "отв.№N" use it).
alter table public.documents drop constraint documents_source_id_content_hash_key;
alter table public.documents alter column source_doc_id set not null;
alter table public.documents
  add constraint documents_source_doc_id_key unique (source_id, source_doc_id);
alter table public.documents add column legacy_no text;
create index documents_content_hash_idx on public.documents (source_id, content_hash);

drop index if exists public.documents_fts_gin_idx;
alter table public.documents drop column fts;

alter table public.documents
  add column fts tsvector generated always as (
    setweight(public.fts_vector(fts_config, question),   'A') ||
    setweight(public.fts_vector(fts_config, key_facts),  'B') ||
    setweight(public.fts_vector(fts_config, text_clean), 'C') ||
    setweight(public.fts_vector(fts_config, context),    'D')
  ) stored;

create index documents_fts_gin_idx on public.documents using gin (fts);

-- 3) `general` = material that is not crop-specific. It is matched under ANY crop
--    filter and labelled as general. Not shown as a crop chip (is_active = false).
insert into public.crops (slug, label_uk, label_ru, sort_order, is_active)
values ('general', 'Загальне (без прив''язки до культури)', 'Общее (без привязки к культуре)', 99, false)
on conflict (slug) do nothing;

-- 4) Hidden near-duplicates: a hidden document points to the version that stays active
--    (old references such as legacy_no / handbook "вN" keep resolving; nothing is deleted).
alter table public.documents
  add column duplicate_of bigint references public.documents (id) on delete set null;
create index documents_duplicate_of_idx on public.documents (duplicate_of);

-- 5) Disputes get a natural key so re-imports update instead of duplicating.
create unique index disputes_topic_crop_uidx on public.disputes (topic, coalesce(crop, ''));

-- 6) service_role (Edge Functions, maintenance scripts) needs explicit table privileges:
--    auto-grant is OFF on this project, so nothing is granted implicitly. RLS is bypassed by
--    service_role itself; anon/authenticated stay on the column-level grants from migration 1.
grant select, insert, update, delete on
  public.sources, public.crops, public.categories, public.synonyms, public.videos,
  public.documents, public.disputes, public.dispute_documents
  to service_role;
