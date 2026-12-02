-- Public search endpoints must not leak raw Postgres errors for malformed input (e.g. {"sources": 5}).
-- _clean_filters() keeps only known keys with the right JSON type, at most 50 values per list, each at most
-- 100 characters. Both public wrappers pass filters through it; unknown or malformed parts are silently ignored.

create or replace function public._clean_filters(f jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $fn$
  select coalesce(jsonb_object_agg(
           e.key,
           case when jsonb_typeof(e.value) = 'array'
                then (select coalesce(jsonb_agg(q.x), '[]'::jsonb)
                      from (select x from jsonb_array_elements_text(e.value) x where length(x) <= 100 limit 50) q)
                else e.value end), '{}'::jsonb)
  from jsonb_each(case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end) e
  where (e.key in ('sources', 'crops', 'doc_types', 'categories', 'varieties', 'rootstocks', 'media', 'years')
         and jsonb_typeof(e.value) = 'array')
     or (e.key = 'exclude_low_info' and jsonb_typeof(e.value) = 'boolean');
$fn$;
revoke all on function public._clean_filters(jsonb) from public, anon, authenticated;
grant execute on function public._clean_filters(jsonb) to service_role;

-- public wrapper: same signature, filters sanitized
create or replace function public.search_documents(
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
    query_text, query_embedding, public._clean_filters(filters), result_limit,
    case when privileged then coalesce(options, '{}'::jsonb) else '{}'::jsonb end);
end;
$fn$;

-- facets: same body as before, but the filters are sanitized first (ff)
create or replace function public.search_facets(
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
