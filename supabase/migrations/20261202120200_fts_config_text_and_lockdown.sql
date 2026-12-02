-- Fixes from the Supabase security advisor after the first push.
-- (documents is still empty, so reshaping columns is safe.)

-- 1) regconfig columns block pg_upgrade. Store the FTS config name as text and
--    resolve it through an immutable wrapper. Only trusted, fixed config names
--    are ever written here (set by import adapters, never by users).
create or replace function public.fts_vector(cfg text, doc text)
returns tsvector
language sql
immutable
parallel safe
set search_path = ''
as $$
  select pg_catalog.to_tsvector(cfg::regconfig, coalesce(doc, ''));
$$;

drop index if exists public.documents_fts_gin_idx;
alter table public.documents drop column fts;
alter table public.documents drop column fts_config;

alter table public.documents
  add column fts_config text not null default 'russian'
    check (fts_config in ('russian', 'simple', 'english'));
comment on column public.documents.fts_config is
  'Text search config per document language (russian now; simple for uk until a better one exists). Extend the check when adding languages.';

alter table public.documents
  add column fts tsvector generated always as (
    setweight(public.fts_vector(fts_config, question),   'A') ||
    setweight(public.fts_vector(fts_config, key_facts),  'B') ||
    setweight(public.fts_vector(fts_config, text_clean), 'C')
  ) stored;

create index documents_fts_gin_idx on public.documents using gin (fts);

-- 2) Supabase's auto-RLS helper (event trigger) must not be callable through the API.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
