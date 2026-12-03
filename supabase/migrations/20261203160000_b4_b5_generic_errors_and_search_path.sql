-- B4 + B5 (security review): generic errors and a pinned search_path.
--
-- B4: the public functions never return a raw Postgres message.
--   * every parameter that could fail type parsing before the function even runs is now jsonb/text, converted INSIDE the function
--     (query_embedding must be a JSON array of 768 numbers, otherwise it is ignored; result_limit is clamped to 1..1000);
--   * any error becomes a generic one: 'request took too long' (57014, statement timeout) or 'invalid request' (22023).
-- B5: every SECURITY DEFINER function runs with search_path = '' (no object can be shadowed through the caller's path);
--   the extension objects the core uses are schema-qualified (extensions.similarity, extensions.levenshtein,
--   operator(extensions.<=>), operator(extensions.<%)). The two small invoker helpers are pinned too.

-- ---------------------------------------------------------------- helpers (private schema: not exposed by the Data API)
create function private.to_vector(p jsonb)
returns extensions.vector
language plpgsql immutable set search_path = ''
as $$
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) <> 768 then return null; end if;
  return (p::text)::extensions.vector(768);
exception when others then
  return null; -- NaN / non-numeric / out-of-range values: ignore the vector, search on text only
end;
$$;
revoke all on function private.to_vector(jsonb) from public;
grant execute on function private.to_vector(jsonb) to anon, authenticated, service_role;

alter function public._clean_filters(jsonb) set search_path = '';
alter function public._is_privileged() set search_path = '';

-- ---------------------------------------------------------------- drop the old public signatures
drop function public.search_documents(text, extensions.vector, jsonb, integer, jsonb);
drop function public.search_facets(text, extensions.vector, jsonb, jsonb);

-- ---------------------------------------------------------------- core (live definition, search_path '' + qualified)
CREATE OR REPLACE FUNCTION public.search_documents_core(query_text text, query_embedding extensions.vector DEFAULT NULL::extensions.vector, filters jsonb DEFAULT '{}'::jsonb, result_limit integer DEFAULT 20, options jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(id bigint, source_id text, source_name text, source_doc_id text, doc_type text, url text, media_youtube_id text, media_title text, timestamp_start integer, timestamp_end integer, doc_date date, date_approx boolean, speaker_roles text[], crops text[], categories text[], varieties text[], rootstocks text[], low_info boolean, snippet text, snippet_kind text, score double precision, matched text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  cfg      jsonb := coalesce((select s.value from public.settings s where s.key = 'search'), '{}'::jsonb)
                    || coalesce(options, '{}'::jsonb);
  rrf_k    integer          := coalesce((cfg ->> 'rrf_k')::integer, 60);
  w_vec    double precision := coalesce((cfg #>> '{weights,vector}')::double precision, 1.0);
  w_fts    double precision := coalesce((cfg #>> '{weights,fts}')::double precision, 1.0);
  w_trg    double precision := coalesce((cfg #>> '{weights,trigram}')::double precision, 0.5);
  w_ent    double precision := coalesce((cfg #>> '{weights,entity}')::double precision, 0.0);
  pool     integer := coalesce((cfg ->> 'candidates')::integer, 60);
  snip     integer := coalesce((cfg ->> 'snippet_chars')::integer, 260);
  trg_min  real    := coalesce((cfg ->> 'trigram_min_similarity')::real, 0.45);
  syn_min  real    := coalesce((cfg ->> 'synonym_fuzzy_min_similarity')::real, 0.6);
  lim      integer := least(greatest(coalesce(result_limit, 20), 1), coalesce((cfg ->> 'max_limit')::integer, 50));

  -- public endpoint: cap the work a single call can cause (500 chars, 12 distinct words)
  qn           text   := btrim(regexp_replace(lower(left(coalesce(query_text, ''), 500)), '[^[:alnum:]]+', ' ', 'g'));
  tokens       text[] := array(
                           select x.t
                           from (select u.t, min(u.ord) as o
                                 from unnest(string_to_array(qn, ' ')) with ordinality as u(t, ord)
                                 where u.t <> ''
                                 group by u.t) x
                           order by x.o
                           limit 12);
  long_tokens  text[];
  rare_tokens  text[];
  syn_terms    text[];
  ent_names    text[];
  ws_query     text;

  f_sources  text[] := case when filters ? 'sources'    then array(select jsonb_array_elements_text(filters -> 'sources'))    end;
  f_crops    text[] := case when filters ? 'crops'      then array(select jsonb_array_elements_text(filters -> 'crops')) || array['general'] end;
  f_types    text[] := case when filters ? 'doc_types'  then array(select jsonb_array_elements_text(filters -> 'doc_types'))  end;
  f_cats     text[] := case when filters ? 'categories' then array(select jsonb_array_elements_text(filters -> 'categories')) end;
  f_vars     text[] := case when filters ? 'varieties'  then array(select jsonb_array_elements_text(filters -> 'varieties'))  end;
  f_roots    text[] := case when filters ? 'rootstocks' then array(select jsonb_array_elements_text(filters -> 'rootstocks')) end;
  f_media    text[] := case when filters ? 'media'      then array(select jsonb_array_elements_text(filters -> 'media'))      end;
  f_years    numeric[] := case when filters ? 'years'
                               then array(select y::numeric from jsonb_array_elements_text(filters -> 'years') y
                                          where y ~ '^[0-9]{4}$')
                          end;
  f_no_low   boolean := coalesce((filters ->> 'exclude_low_info')::boolean, false);

  hl_start text := chr(57344);  -- U+E000
  hl_stop  text := chr(57345);  -- U+E001
  hl_words integer := greatest(8, snip / 6);
  trg_words integer := least(greatest(coalesce((cfg ->> 'trigram_max_words')::integer, 6), 1), 12);
begin
  if cardinality(tokens) = 0 and query_embedding is null then
    return;
  end if;
  qn := array_to_string(tokens, ' ');  -- keep the phrase matching consistent with the capped tokens
  long_tokens := array(select t from unnest(tokens) t where length(t) >= 4);
  -- B6: trigram matching only for the longest (= rarest) few words, through the GIN index
  -- B6b: word_similarity on long texts costs ~0.4 ms per document per word, so trigram runs only for words that have NO exact
  -- full-text match in any language config (typos / unknown spellings), longest first, at most trg_words of them.
  rare_tokens := array(
    select t from unnest(long_tokens) t
    where not exists (
      select 1 from (select distinct d0.fts_config as c from public.documents d0) cf
      where exists (select 1 from public.documents d1
                    where d1.fts_config = cf.c and d1.fts @@ websearch_to_tsquery(cf.c::regconfig, t)))
    order by length(t) desc, t limit trg_words);
  perform set_config('pg_trgm.word_similarity_threshold', trg_min::text, true);

  -- Query expansion (exact phrase OR near-spelling of a synonym variant: trigram similarity / edit distance).
  select array_agg(distinct x.nv), array_agg(distinct x.canonical) filter (where x.etype in ('variety', 'rootstock'))
  into syn_terms, ent_names
  from (
    select btrim(regexp_replace(lower(v), '[^[:alnum:]]+', ' ', 'g')) as nv, s.canonical, s.entity_type as etype
    from public.synonyms s
    cross join lateral unnest(s.variants || lower(s.canonical)) as v
    where exists (
      select 1
      from unnest(s.variants || lower(s.canonical)) sv
      cross join lateral (select btrim(regexp_replace(lower(sv), '[^[:alnum:]]+', ' ', 'g')) as nsv) n
      where position(' ' || n.nsv || ' ' in ' ' || qn || ' ') > 0
         or exists (
              select 1 from unnest(long_tokens) t
              where extensions.similarity(n.nsv, t) >= syn_min
                 or (position(' ' in n.nsv) = 0 and length(n.nsv) >= 5 and abs(length(n.nsv) - length(t)) <= 2
                     and extensions.levenshtein(n.nsv, t) <= case when length(n.nsv) >= 8 then 2 else 1 end))
    )
  ) x
  where x.nv <> '';

  ws_query := array_to_string(
    tokens || array(select '"' || nv || '"' from unnest(coalesce(syn_terms, '{}'::text[])) nv),
    ' or ');

  return query
  with cfgs as (
    select distinct d.fts_config as c from public.documents d
  ),
  tq as (
    select c.c, websearch_to_tsquery(c.c::regconfig, ws_query) as q from cfgs c
  ),
  base as (
    select d.id, d.fts, d.fts_config, d.embedding, d.question, d.text_clean, d.trgm_text,
           d.varieties || d.varieties_derived as all_varieties, d.rootstocks || d.rootstocks_derived as all_rootstocks
    from public.documents d
    join public.sources s on s.id = d.source_id
    left join public.videos v on v.id = d.media_id
    where not d.is_hidden and not s.is_hidden and (v.id is null or not v.is_hidden)
      and (f_sources is null or d.source_id = any (f_sources))
      and (f_crops   is null or d.crops && f_crops)
      and (f_types   is null or d.doc_type = any (f_types))
      and (f_cats    is null or d.categories && f_cats)
      and (f_vars    is null or (d.varieties || d.varieties_derived) && f_vars)
      and (f_roots   is null or (d.rootstocks || d.rootstocks_derived) && f_roots)
      and (f_media   is null or v.source_media_id = any (f_media))
      and (f_years   is null or coalesce(extract(year from d.date), extract(year from v.published_at),
                                         (v.meta ->> 'published_year_approx')::numeric) = any (f_years))
      and not (f_no_low and d.low_info)
  ),
  vec as (
    select b.id, row_number() over (order by b.embedding operator(extensions.<=>) query_embedding) as rk
    from base b
    where query_embedding is not null and b.embedding is not null
    order by b.embedding operator(extensions.<=>) query_embedding
    limit pool
  ),
  fts as (
    select b.id, row_number() over (order by ts_rank_cd(b.fts, t.q, 32) desc, b.id) as rk
    from base b join tq t on t.c = b.fts_config
    where b.fts @@ t.q
    order by ts_rank_cd(b.fts, t.q, 32) desc, b.id
    limit pool
  ),
  trg_hit as (  -- candidates through the GIN trigram index: one index scan per rare word
    select distinct x.id
    from unnest(rare_tokens) t
    cross join lateral (select d.id from public.documents d where t operator(extensions.<%) d.trgm_text) x
  ),
  trg_s as (
    select b.id,
      (select coalesce(sum(w.ws), 0)
       from (select extensions.word_similarity(t, b.trgm_text) as ws from unnest(rare_tokens) t) w
       where w.ws >= trg_min) as sc
    from base b join trg_hit h on h.id = b.id
  ),
  trg as (
    select s.id, row_number() over (order by s.sc desc, s.id) as rk
    from trg_s s where s.sc > 0
    order by s.sc desc, s.id
    limit pool
  ),
  ent_s as (
    select b.id,
           (select count(*) from unnest(b.all_varieties || b.all_rootstocks) e where e = any (ent_names)) as n,
           coalesce(ts_rank_cd(b.fts, t.q, 32), 0) as r
    from base b left join tq t on t.c = b.fts_config
    where w_ent > 0 and ent_names is not null and (b.all_varieties || b.all_rootstocks) && ent_names
  ),
  ent as (
    select s.id, row_number() over (order by s.n desc, s.r desc, s.id) as rk
    from ent_s s
    order by s.n desc, s.r desc, s.id
    limit pool
  ),
  fused as (
    select u.id, sum(u.s) as sc, array_agg(distinct u.b order by u.b) as matched
    from (
      select v.id, w_vec / (rrf_k + v.rk) as s, 'vector'::text as b from vec v
      union all select f.id, w_fts / (rrf_k + f.rk), 'fts' from fts f
      union all select g.id, w_trg / (rrf_k + g.rk), 'trigram' from trg g
      union all select e.id, w_ent / (rrf_k + e.rk), 'entity' from ent e
    ) u
    group by u.id
    order by sum(u.s) desc
    limit lim
  ),
  shaped as (
    select d.id, d.source_id, s.name as source_name, d.source_doc_id, d.doc_type, d.url,
           v.source_media_id, v.title, d.timestamp_start, d.timestamp_end, d.date, d.date_approx, d.speaker_roles,
           d.crops, d.categories,
           array(select distinct x from unnest(d.varieties || d.varieties_derived) x order by x) as vars,
           array(select distinct x from unnest(d.rootstocks || d.rootstocks_derived) x order by x) as roots,
           d.low_info,
           -- replies: public snippet = the SUMMARY line; fragments (and replies without a summary): excerpt
           (d.doc_type in ('answer', 'author_comment') and btrim(coalesce(d.key_facts, '')) <> '') as use_summary,
           d.key_facts,
           case when length(d.key_facts) > snip then regexp_replace(left(d.key_facts, snip), '\s\S*$', '') || '…' else d.key_facts end as kf_prefix,
           d.text_clean, d.fts_config, t.q as tsq, f.sc, f.matched
    from fused f
    join public.documents d on d.id = f.id
    join public.sources s on s.id = d.source_id
    left join public.videos v on v.id = d.media_id
    left join tq t on t.c = d.fts_config
  )
  select h.id, h.source_id, h.source_name, h.source_doc_id, h.doc_type, h.url,
         h.source_media_id, h.title, h.timestamp_start, h.timestamp_end, h.date, h.date_approx, h.speaker_roles,
         h.crops, h.categories, h.vars, h.roots, h.low_info,
         -- B1: the public snippet is ALWAYS a fixed prefix of the summary line (key_facts); only the highlighting depends on
         -- the query, never the text window, so the original text cannot be reconstructed by sliding a window over it
         case when btrim(coalesce(h.key_facts, '')) = '' then ''
              else ts_headline(h.fts_config::regconfig, h.kf_prefix, coalesce(h.tsq, ''::tsquery),
                     format('HighlightAll=true, StartSel=%s, StopSel=%s', hl_start, hl_stop)) end as snippet,
         'summary'::text as snippet_kind,
         h.sc as score, h.matched
  from shaped h
  order by h.sc desc, h.id;
end;
$function$;

-- ---------------------------------------------------------------- public search wrapper
create function public.search_documents(
  query_text      text,
  query_embedding jsonb default null,
  filters         jsonb default '{}'::jsonb,
  result_limit    jsonb default '20'::jsonb,
  options         jsonb default '{}'::jsonb
)
returns table (id bigint, source_id text, source_name text, source_doc_id text, doc_type text, url text, media_youtube_id text, media_title text, timestamp_start integer, timestamp_end integer, doc_date date, date_approx boolean, speaker_roles text[], crops text[], categories text[], varieties text[], rootstocks text[], low_info boolean, snippet text, snippet_kind text, score double precision, matched text[])
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
declare
  jwt_role   text := '';
  privileged boolean;
  lim        integer := 20;
begin
  begin
    jwt_role := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  exception when others then jwt_role := '';
  end;
  privileged := jwt_role = 'service_role' or session_user in ('postgres', 'supabase_admin');
  begin
    lim := least(greatest(coalesce((result_limit #>> '{}')::integer, 20), 1), 1000);
  exception when others then lim := 20;
  end;
  return query
  select * from public.search_documents_core(
    query_text, private.to_vector(query_embedding), public._clean_filters(filters), lim,
    case when privileged and jsonb_typeof(options) = 'object' then options else '{}'::jsonb end);
exception
  when query_canceled then raise exception 'request took too long' using errcode = '57014';
  when others then raise exception 'invalid request' using errcode = '22023';
end;
$fn$;

-- ---------------------------------------------------------------- facets
create function public.search_facets(
  query_text      text,
  query_embedding jsonb default null,
  filters         jsonb default '{}'::jsonb,
  options         jsonb default '{}'::jsonb
)
returns table (facet text, value text, label text, n bigint)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
declare
  fcfg      jsonb;
  pool      integer;
  max_vals  integer;
  qtext     text := left(coalesce(query_text, ''), 500);
  ff        jsonb := public._clean_filters(filters);
  f_sources text[] := case when ff ? 'sources'    then array(select jsonb_array_elements_text(ff -> 'sources'))    end;
  f_crops   text[] := case when ff ? 'crops'      then array(select jsonb_array_elements_text(ff -> 'crops')) || array['general'] end;
  f_types   text[] := case when ff ? 'doc_types'  then array(select jsonb_array_elements_text(ff -> 'doc_types'))  end;
  f_cats    text[] := case when ff ? 'categories' then array(select jsonb_array_elements_text(ff -> 'categories')) end;
  f_vars    text[] := case when ff ? 'varieties'  then array(select jsonb_array_elements_text(ff -> 'varieties'))  end;
  f_roots   text[] := case when ff ? 'rootstocks' then array(select jsonb_array_elements_text(ff -> 'rootstocks')) end;
begin
  fcfg := coalesce((select s.value from public.settings s where s.key = 'facets'), '{}'::jsonb)
          || case when public._is_privileged() and jsonb_typeof(options) = 'object' then options else '{}'::jsonb end;
  pool := greatest(1, least(coalesce((fcfg ->> 'facet_pool')::integer, 400), 1000));
  max_vals := greatest(1, least(coalesce((fcfg ->> 'max_values_per_facet')::integer, 30), 100));
  return query
  with cand as (
    select * from public.search_documents_core(
      qtext, private.to_vector(query_embedding), '{}'::jsonb, pool,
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
exception
  when query_canceled then raise exception 'request took too long' using errcode = '57014';
  when others then raise exception 'invalid request' using errcode = '22023';
end;
$fn$;

-- ---------------------------------------------------------------- grants and comments (as before)
comment on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) is
  'INTERNAL implementation of hybrid search. Not callable by anon/authenticated. search_path pinned to empty (B5).';
revoke all on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) from public, anon, authenticated;
grant execute on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) to service_role;

comment on function public.search_documents(text, jsonb, jsonb, jsonb, jsonb) is
  'Hybrid search. PUBLIC BY DESIGN (security definer): metadata + a fixed prefix of the summary line only. query_embedding = JSON array of 768 numbers (optional). options honoured only for service_role / database admins. Generic errors only.';
revoke all on function public.search_documents(text, jsonb, jsonb, jsonb, jsonb) from public;
grant execute on function public.search_documents(text, jsonb, jsonb, jsonb, jsonb) to anon, authenticated, service_role;

comment on function public.search_facets(text, jsonb, jsonb, jsonb) is
  'Facet counts for the current query (disjunctive). PUBLIC BY DESIGN (security definer). Generic errors only.';
revoke all on function public.search_facets(text, jsonb, jsonb, jsonb) from public;
grant execute on function public.search_facets(text, jsonb, jsonb, jsonb) to anon, authenticated, service_role;
