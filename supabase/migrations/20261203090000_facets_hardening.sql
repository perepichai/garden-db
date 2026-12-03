-- Hardening of search_facets() to match search_documents() (owner review, round 6, point 1):
--  * `options` override (facet_pool, max_values_per_facet) honoured ONLY for service_role / database admins;
--    anon and authenticated cannot change the 400-candidate pool or the per-facet value limit;
--  * the same filter sanitizer (_clean_filters), already used;
--  * the same query-text cap, now explicit here too: 500 characters (the core additionally keeps at most 12 distinct
--    words), so the facets path can never cost more than the search path;
--  * hard upper bounds even for privileged callers: pool <= 1000, values per facet <= 100.
-- The signature changes (one more argument, defaulted), so the function is dropped and recreated with the same grants.

create or replace function public._is_privileged()
returns boolean
language sql
stable
set search_path = public
as $fn$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role'
         or session_user in ('postgres', 'supabase_admin');
$fn$;
revoke all on function public._is_privileged() from public, anon, authenticated;
grant execute on function public._is_privileged() to service_role;

drop function public.search_facets(text, extensions.vector, jsonb);

create function public.search_facets(
  query_text      text,
  query_embedding extensions.vector(768) default null,
  filters         jsonb default '{}'::jsonb,
  options         jsonb default '{}'::jsonb
)
returns table (facet text, value text, label text, n bigint)
language plpgsql
stable
security definer
set search_path = extensions, public
as $fn$
#variable_conflict use_column
declare
  fcfg      jsonb   := coalesce((select s.value from public.settings s where s.key = 'facets'), '{}'::jsonb)
                       || case when public._is_privileged() then coalesce(options, '{}'::jsonb) else '{}'::jsonb end;
  pool      integer := greatest(1, least(coalesce((fcfg ->> 'facet_pool')::integer, 400), 1000));
  max_vals  integer := greatest(1, least(coalesce((fcfg ->> 'max_values_per_facet')::integer, 30), 100));
  qtext     text    := left(coalesce(query_text, ''), 500);
  ff        jsonb   := public._clean_filters(filters);
  f_sources text[] := case when ff ? 'sources'    then array(select jsonb_array_elements_text(ff -> 'sources'))    end;
  f_crops   text[] := case when ff ? 'crops'      then array(select jsonb_array_elements_text(ff -> 'crops')) || array['general'] end;
  f_types   text[] := case when ff ? 'doc_types'  then array(select jsonb_array_elements_text(ff -> 'doc_types'))  end;
  f_cats    text[] := case when ff ? 'categories' then array(select jsonb_array_elements_text(ff -> 'categories')) end;
  f_vars    text[] := case when ff ? 'varieties'  then array(select jsonb_array_elements_text(ff -> 'varieties'))  end;
  f_roots   text[] := case when ff ? 'rootstocks' then array(select jsonb_array_elements_text(ff -> 'rootstocks')) end;
begin
  return query
  with cand as (
    -- candidates WITHOUT the facet filters; the filters are applied below, facet by facet
    select * from public.search_documents_core(
      qtext, query_embedding, '{}'::jsonb, pool,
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

comment on function public.search_facets(text, extensions.vector, jsonb, jsonb) is
  'Facet counts for the current query (disjunctive). PUBLIC BY DESIGN (security definer): counts and labels only. `options` honoured only for service_role / database admins; pool <= 1000, values per facet <= 100.';
revoke all on function public.search_facets(text, extensions.vector, jsonb, jsonb) from public;
grant execute on function public.search_facets(text, extensions.vector, jsonb, jsonb) to anon, authenticated, service_role;
