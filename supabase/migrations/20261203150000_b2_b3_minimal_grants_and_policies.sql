-- B2 + B3 (security review): minimal anon grants, visibility policies, disputes as draft/published.
--
-- Why a private schema: RLS policies used sub-selects on sources/videos, so anon had to be able to read their `is_hidden`
-- columns just for the policy to work. Visibility is now decided by SECURITY DEFINER helpers in the schema `private`,
-- which the Data API does not expose; anon needs no `is_hidden` grant at all.
--
-- B3 rules:
--   * a hidden source hides its videos and documents;
--   * a hidden VIDEO hides its documents and their dispute links;
--   * a dispute is visible to anon only when publication_status = 'published' AND it has at least one visible linked document;
--   * all 26 existing disputes start as 'draft' (the owner reviews them before publishing).
--
-- B2: what anon can still read directly, and why (everything else goes through the search RPCs, which are definers):
--   crops, categories ........ all columns: chip labels
--   sources .................. id, name, type, url, attribution_text, collected_at: the "About" page (name, link, attribution, date)
--   videos ................... id, source_id, source_media_id, title, url, kind, published_at: media page header, links to YouTube
--   documents ................ id, source_id, doc_type, media_id, url, timestamp_start/end, date, date_approx, speaker_roles,
--                              crops, categories, varieties, rootstocks: metadata of a media page / a record link. NO text, no summary.
--   disputes ................. id, topic, crop, versions, status (published ones only)
--   dispute_documents ........ both columns (visible pairs only)
-- Revoked from anon: documents.source_doc_id, language, is_hidden; sources.language, crops, is_hidden; videos.is_hidden;
-- the whole `synonyms` table (internal tuning vocabulary); EXECUTE on fts_vector and set_updated_at.

-- ------------------------------------------------------------------ private visibility helpers
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated, service_role;

create function private.source_visible(p_id text)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.sources s where s.id = p_id and not s.is_hidden) $$;

create function private.video_visible(p_id bigint)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.videos v join public.sources s on s.id = v.source_id
                     where v.id = p_id and not v.is_hidden and not s.is_hidden) $$;

create function private.doc_visible(p_id bigint)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.documents d
                     join public.sources s on s.id = d.source_id
                     left join public.videos v on v.id = d.media_id
                     where d.id = p_id and not d.is_hidden and not s.is_hidden and (v.id is null or not v.is_hidden)) $$;

-- published AND at least one visible linked document
alter table public.disputes
  add column publication_status text not null default 'draft' check (publication_status in ('draft', 'published'));
comment on column public.disputes.publication_status is 'draft = owner review pending (invisible to anon); published = visible when at least one linked document is visible.';

create function private.dispute_visible(p_id bigint)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.disputes x
                     where x.id = p_id and x.publication_status = 'published'
                       and exists (select 1 from public.dispute_documents dd
                                   where dd.dispute_id = x.id and private.doc_visible(dd.document_id))) $$;

revoke all on function private.source_visible(text), private.video_visible(bigint), private.doc_visible(bigint), private.dispute_visible(bigint) from public;
grant execute on function private.source_visible(text), private.video_visible(bigint), private.doc_visible(bigint), private.dispute_visible(bigint)
  to anon, authenticated, service_role;

-- ------------------------------------------------------------------ policies (read-only; writes only via service role)
drop policy sources_read on public.sources;
create policy sources_read on public.sources for select to anon, authenticated using (private.source_visible(id));

drop policy videos_read on public.videos;
create policy videos_read on public.videos for select to anon, authenticated using (private.video_visible(id));

drop policy documents_read on public.documents;
create policy documents_read on public.documents for select to anon, authenticated using (private.doc_visible(id));

drop policy disputes_read on public.disputes;
create policy disputes_read on public.disputes for select to anon, authenticated using (private.dispute_visible(id));

drop policy dispute_documents_read on public.dispute_documents;
create policy dispute_documents_read on public.dispute_documents for select to anon, authenticated
  using (private.dispute_visible(dispute_id) and private.doc_visible(document_id));

-- ------------------------------------------------------------------ B2: column grants
revoke select (source_doc_id, language, is_hidden) on public.documents from anon, authenticated;
revoke select (language, crops, is_hidden) on public.sources from anon, authenticated;
revoke select (is_hidden) on public.videos from anon, authenticated;

revoke select on public.disputes from anon, authenticated;
grant select (id, topic, crop, versions, status) on public.disputes to anon, authenticated;

revoke select on public.synonyms from anon, authenticated;

-- functions that anon never needs to call (the generated search column keeps working: it runs as the writing role)
revoke execute on function public.fts_vector(text, text) from public, anon, authenticated;
grant execute on function public.fts_vector(text, text) to service_role;
revoke execute on function public.set_updated_at() from public, anon, authenticated;
