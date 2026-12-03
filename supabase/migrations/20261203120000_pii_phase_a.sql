-- Phase A (personal data), applied in ONE migration (owner decision):
--  * documents.text_original is NOT stored in the database any more (data minimization; the raw text lives only in the
--    local data/ files; content_hash is computed at prepare time);
--  * documents.speaker (a free-text name) is replaced by speaker_roles text[] (roles only, never a name or a region);
--  * context is INTERNAL ONLY: removed from the full-text vector (it was weight D) so it is no longer searchable, and it
--    is never part of the embedding input (see ai.config.ts, embedding version 2);
--  * terms is no longer readable by anon (the UI does not use it);
--  * every stored vector is deleted: they were built from unscrubbed text and from the old input format. All active
--    documents must be embedded again from the scrubbed text (embedding version 2).
-- The two search functions are re-created with speaker_roles instead of speaker (definitions taken from the live
-- database; nothing else in them changes). Grants are re-applied exactly as before.

-- 1) vectors: delete all (they encode unscrubbed text)
update public.documents
set embedding = null, embedding_model = null, embedding_version = null, embedding_dim = null, embedding_content_hash = null;

-- 2) roles instead of a speaker name
alter table public.documents add column speaker_roles text[] not null default '{}';
comment on column public.documents.speaker_roles is 'Roles only (author | nursery_channel | nursery_staff | garden_owner | guest | other | unknown); never a name or a region.';

-- 3) full-text vector WITHOUT context (internal-only field)
drop index if exists public.documents_fts_gin_idx;
alter table public.documents drop column fts;
alter table public.documents
  add column fts tsvector generated always as (
    setweight(public.fts_vector(fts_config, question),   'A') ||
    setweight(public.fts_vector(fts_config, key_facts),  'B') ||
    setweight(public.fts_vector(fts_config, text_clean), 'C')
  ) stored;
create index documents_fts_gin_idx on public.documents using gin (fts);

-- 4) the search functions (return speaker_roles) must be dropped BEFORE the column they use goes away
drop function public.search_documents(text, extensions.vector, jsonb, integer, jsonb);
drop function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb);

-- 5) drop the stored raw text and the speaker name
alter table public.documents drop column text_original;
alter table public.documents drop column speaker;

-- 6) re-create the functions
CREATE OR REPLACE FUNCTION public.search_documents_core(query_text text, query_embedding extensions.vector DEFAULT NULL::extensions.vector, filters jsonb DEFAULT '{}'::jsonb, result_limit integer DEFAULT 20, options jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(id bigint, source_id text, source_name text, source_doc_id text, doc_type text, url text, media_youtube_id text, media_title text, timestamp_start integer, timestamp_end integer, doc_date date, date_approx boolean, speaker_roles    text[], crops text[], categories text[], varieties text[], rootstocks text[], low_info boolean, snippet text, snippet_kind text, score double precision, matched text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'extensions', 'public'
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
begin
  if cardinality(tokens) = 0 and query_embedding is null then
    return;
  end if;
  qn := array_to_string(tokens, ' ');  -- keep the phrase matching consistent with the capped tokens
  long_tokens := array(select t from unnest(tokens) t where length(t) >= 4);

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
              where similarity(n.nsv, t) >= syn_min
                 or (position(' ' in n.nsv) = 0 and length(n.nsv) >= 5 and abs(length(n.nsv) - length(t)) <= 2
                     and levenshtein(n.nsv, t) <= case when length(n.nsv) >= 8 then 2 else 1 end))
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
    select d.id, d.fts, d.fts_config, d.embedding, d.question, d.text_clean,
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
    select b.id, row_number() over (order by b.embedding <=> query_embedding) as rk
    from base b
    where query_embedding is not null and b.embedding is not null
    order by b.embedding <=> query_embedding
    limit pool
  ),
  fts as (
    select b.id, row_number() over (order by ts_rank_cd(b.fts, t.q, 32) desc, b.id) as rk
    from base b join tq t on t.c = b.fts_config
    where b.fts @@ t.q
    order by ts_rank_cd(b.fts, t.q, 32) desc, b.id
    limit pool
  ),
  trg_s as (
    select b.id,
      (select coalesce(sum(x.ws), 0)
       from (select word_similarity(t, coalesce(b.question, '') || ' ' || b.text_clean) as ws
             from unnest(long_tokens) t) x
       where x.ws >= trg_min) as sc
    from base b
    where cardinality(long_tokens) > 0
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
           d.key_facts, d.text_clean, d.fts_config, t.q as tsq, f.sc, f.matched
    from fused f
    join public.documents d on d.id = f.id
    join public.sources s on s.id = d.source_id
    left join public.videos v on v.id = d.media_id
    left join tq t on t.c = d.fts_config
  )
  select h.id, h.source_id, h.source_name, h.source_doc_id, h.doc_type, h.url,
         h.source_media_id, h.title, h.timestamp_start, h.timestamp_end, h.date, h.date_approx, h.speaker_roles,
         h.crops, h.categories, h.vars, h.roots, h.low_info,
         left(
           ts_headline(h.fts_config::regconfig, case when h.use_summary then h.key_facts else h.text_clean end,
             coalesce(h.tsq, ''::tsquery),
             format('MaxFragments=1, MaxWords=%s, MinWords=%s, StartSel=%s, StopSel=%s',
                    hl_words, hl_words / 2, hl_start, hl_stop)),
           snip + 8) as snippet,
         case when h.use_summary then 'summary' else 'excerpt' end as snippet_kind,
         h.sc as score, h.matched
  from shaped h
  order by h.sc desc, h.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.search_documents(query_text text, query_embedding extensions.vector DEFAULT NULL::extensions.vector, filters jsonb DEFAULT '{}'::jsonb, result_limit integer DEFAULT 20, options jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(id bigint, source_id text, source_name text, source_doc_id text, doc_type text, url text, media_youtube_id text, media_title text, timestamp_start integer, timestamp_end integer, doc_date date, date_approx boolean, speaker_roles    text[], crops text[], categories text[], varieties text[], rootstocks text[], low_info boolean, snippet text, snippet_kind text, score double precision, matched text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'extensions', 'public'
AS $function$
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
$function$;

comment on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) is
  'INTERNAL implementation of hybrid search. Not callable by anon/authenticated. Use public.search_documents().';
revoke all on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) from public, anon, authenticated;
grant execute on function public.search_documents_core(text, extensions.vector, jsonb, integer, jsonb) to service_role;

comment on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) is
  'Hybrid search (vector + full-text + trigram, RRF). PUBLIC BY DESIGN (security definer): metadata + a short snippet only. Replies: summary line (snippet_kind=summary); fragments: excerpt. Never questions. options honoured only for service_role / database admins. Highlight sentinels U+E000/U+E001.';
revoke all on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) from public;
grant execute on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) to anon, authenticated, service_role;

-- 7) column grants for anon / authenticated
grant select (speaker_roles) on public.documents to anon, authenticated;
revoke select (terms) on public.documents from anon, authenticated; -- internal tags; scrubbed, but the UI does not need them
