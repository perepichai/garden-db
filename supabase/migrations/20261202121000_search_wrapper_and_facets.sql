-- SECURITY FIX + facets.
--
-- FIX: `options` of search_documents() let ANY anonymous caller override the caps (snippet_chars, max_limit,
-- candidates): a test returned 102 rows instead of 50 and snippets up to 1,654 characters instead of 268, defeating
-- the snippet-length rule and easing bulk extraction. The implementation becomes an INTERNAL function
-- (search_documents_core, not callable by anon/authenticated) and the public search_documents() is a thin wrapper
-- with the same signature that honours `options` only for privileged callers (service_role JWT or a database admin
-- session, used for tuning experiments) and ignores it for everyone else.
--
-- FACETS: search_facets() returns counts by source / crop / doc type / category / variety / rootstock for the
-- current query. Disjunctive: the counts of a facet ignore that facet's own filter, so users can switch values.
-- Counts are computed over the top `facet_pool` candidates of the query (not the whole table); `general` crop is
-- not listed (it matches under every crop filter).

-- ---------------------------------------------------------------- 1) internal core
alter function public.search_documents(text, extensions.vector, jsonb, integer, jsonb)
  rename to search_documents_core;
revoke all on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb)
  to service_role;
comment on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) is
  'INTERNAL implementation of hybrid search. Not callable by anon/authenticated. Use public.search_documents().';

-- ---------------------------------------------------------------- 2) public wrapper
create function public.search_documents(
  query_text      text,
  query_embedding extensions.vector(768) default null,
  filters         jsonb default '{}'::jsonb,
  result_limit    integer default 20,
  options         jsonb default '{}'::jsonb
)
returns table (
  id               bigint,
  source_id        text,
  source_name      text,
  source_doc_id    text,
  doc_type         text,
  url              text,
  media_youtube_id text,
  media_title      text,
  timestamp_start  integer,
  timestamp_end    integer,
  doc_date         date,
  date_approx      boolean,
  speaker          text,
  crops            text[],
  categories       text[],
  varieties        text[],
  rootstocks       text[],
  low_info         boolean,
  snippet          text,
  snippet_kind     text,
  score            double precision,
  matched          text[]
)
language plpgsql
stable
security definer
set search_path = extensions, public
as $fn$
#variable_conflict use_column
declare
  jwt_role   text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  privileged boolean := jwt_role = 'service_role' or session_user in ('postgres', 'supabase_admin');
begin
  return query
  select * from public.search_documents_core(
    query_text, query_embedding, filters, result_limit,
    case when privileged then coalesce(options, '{}'::jsonb) else '{}'::jsonb end);
end;
$fn$;

comment on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) is
  'Hybrid search (vector + full-text + trigram, RRF). PUBLIC BY DESIGN (security definer): metadata + a short snippet only. Replies: summary line (snippet_kind=summary); fragments: excerpt. Never questions. `options` is honoured only for service_role / database admins. Highlight sentinels U+E000/U+E001.';
revoke all on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) from public;
grant execute on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------- 3) facets
insert into public.settings (key, value, description) values (
  'facets',
  jsonb_build_object('facet_pool', 400, 'max_values_per_facet', 30),
  'Facet counts are computed over the top `facet_pool` candidates of the query; at most `max_values_per_facet` values per facet.'
) on conflict (key) do nothing;

create function public.search_facets(
  query_text      text,
  query_embedding extensions.vector(768) default null,
  filters         jsonb default '{}'::jsonb
)
returns table (facet text, value text, label text, n bigint)
language plpgsql
stable
security definer
set search_path = extensions, public
as $fn$
#variable_conflict use_column
declare
  fcfg      jsonb   := coalesce((select s.value from public.settings s where s.key = 'facets'), '{}'::jsonb);
  pool      integer := least(coalesce((fcfg ->> 'facet_pool')::integer, 400), 1000);
  max_vals  integer := least(coalesce((fcfg ->> 'max_values_per_facet')::integer, 30), 100);
  f_sources text[] := case when filters ? 'sources'    then array(select jsonb_array_elements_text(filters -> 'sources'))    end;
  f_crops   text[] := case when filters ? 'crops'      then array(select jsonb_array_elements_text(filters -> 'crops')) || array['general'] end;
  f_types   text[] := case when filters ? 'doc_types'  then array(select jsonb_array_elements_text(filters -> 'doc_types'))  end;
  f_cats    text[] := case when filters ? 'categories' then array(select jsonb_array_elements_text(filters -> 'categories')) end;
  f_vars    text[] := case when filters ? 'varieties'  then array(select jsonb_array_elements_text(filters -> 'varieties'))  end;
  f_roots   text[] := case when filters ? 'rootstocks' then array(select jsonb_array_elements_text(filters -> 'rootstocks')) end;
begin
  return query
  with cand as (
    -- candidates WITHOUT the facet filters; the filters are applied below, facet by facet
    select * from public.search_documents_core(
      query_text, query_embedding, '{}'::jsonb, pool,
      jsonb_build_object('max_limit', pool, 'candidates', pool))
  ),
  flags as (
    select c.*,
      (f_sources is null or c.source_id = any (f_sources))  as ok_source,
      (f_crops   is null or c.crops && f_crops)             as ok_crop,
      (f_types   is null or c.doc_type = any (f_types))     as ok_type,
      (f_cats    is null or c.categories && f_cats)         as ok_cat,
      (f_vars    is null or c.varieties && f_vars)          as ok_var,
      (f_roots   is null or c.rootstocks && f_roots)        as ok_root
    from cand c
  ),
  counted as (
    select 'source'::text as facet, f.source_id as value, f.source_name as label, count(*) as n
      from flags f where ok_crop and ok_type and ok_cat and ok_var and ok_root group by f.source_id, f.source_name
    union all
    select 'crop', x, coalesce(cr.label_uk, x), count(*)
      from flags f cross join lateral unnest(f.crops) x left join public.crops cr on cr.slug = x
      where x <> 'general' and ok_source and ok_type and ok_cat and ok_var and ok_root group by x, cr.label_uk
    union all
    select 'doc_type', f.doc_type,
           case f.doc_type when 'answer' then 'Відповідь автора' when 'transcript' then 'Фрагмент відео'
                           when 'author_comment' then 'Коментар автора' else f.doc_type end, count(*)
      from flags f where ok_source and ok_crop and ok_cat and ok_var and ok_root group by f.doc_type
    union all
    select 'category', x, coalesce(ca.label_uk, x), count(*)
      from flags f cross join lateral unnest(f.categories) x left join public.categories ca on ca.slug = x
      where ok_source and ok_crop and ok_type and ok_var and ok_root group by x, ca.label_uk
    union all
    select 'variety', x, x, count(*)
      from flags f cross join lateral unnest(f.varieties) x
      where ok_source and ok_crop and ok_type and ok_cat and ok_root group by x
    union all
    select 'rootstock', x, x, count(*)
      from flags f cross join lateral unnest(f.rootstocks) x
      where ok_source and ok_crop and ok_type and ok_cat and ok_var group by x
  ),
  ranked as (
    select c.*, row_number() over (partition by c.facet order by c.n desc, c.value) as rk from counted c
  )
  select r.facet, r.value, r.label, r.n from ranked r where r.rk <= max_vals order by r.facet, r.n desc, r.value;
end;
$fn$;

comment on function public.search_facets(text, extensions.vector, jsonb) is
  'Facet counts for the current query (disjunctive: a facet ignores its own filter). PUBLIC BY DESIGN (security definer): returns counts and labels only.';
revoke all on function public.search_facets(text, extensions.vector, jsonb) from public;
grant execute on function public.search_facets(text, extensions.vector, jsonb) to anon, authenticated, service_role;
