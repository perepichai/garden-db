-- Stage 2: hybrid search.
--   vectors (pgvector, cosine) + full-text (per-document FTS config) + trigram (typos),
--   fused with Reciprocal Rank Fusion (weights and k come from `settings`, overridable per call),
--   query expansion through the synonyms table (exact phrase match + fuzzy spelling match).
-- Security model: anon cannot read text columns (migration 1). This SECURITY DEFINER function is the ONLY
-- public way to search: it returns metadata + a SNIPPET of configured length taken from text_clean
-- (answers / fragments) and never from questions, and it excludes hidden documents, sources and videos.
-- Without a query embedding (e.g. daily embedding quota used up) it still works on full-text + trigram.

-- ------------------------------------------------------------------ settings (no hardcoding)
create table public.settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  updated_at  timestamptz not null default now()
);
alter table public.settings enable row level security;
revoke all on public.settings from anon, authenticated;
grant select, insert, update, delete on public.settings to service_role;
-- no anon policy on purpose: only SECURITY DEFINER functions and service_role read settings

insert into public.settings (key, value, description) values (
  'search',
  jsonb_build_object(
    'rrf_k', 60,                                   -- Reciprocal Rank Fusion constant
    'weights', jsonb_build_object('vector', 1.0, 'fts', 1.0, 'trigram', 0.5),
    'candidates', 60,                              -- top-N per branch before fusion
    'snippet_chars', 260,                          -- snippet length shown publicly
    'trigram_min_similarity', 0.45,                -- per-token word_similarity threshold
    'synonym_fuzzy_min_similarity', 0.6,           -- typo tolerance when matching query words to synonym variants
    'max_limit', 50
  ),
  'Hybrid search tuning. Any key can be overridden per call through the `options` argument of search_documents().'
);

-- ------------------------------------------------------------------ search_documents
-- filters (all optional): sources[], crops[], doc_types[], categories[], varieties[], rootstocks[],
--   media[] (YouTube ids), years[] (ints), exclude_low_info (bool).
--   `crops` always also matches the 'general' crop (material that is not crop-specific).
-- Snippet highlighting uses private-use sentinels U+E000 (start) and U+E001 (end), NOT HTML:
--   the client must HTML-escape the text and then turn the sentinels into <mark> tags.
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
  cfg      jsonb := coalesce((select s.value from public.settings s where s.key = 'search'), '{}'::jsonb)
                    || coalesce(options, '{}'::jsonb);
  rrf_k    integer          := coalesce((cfg ->> 'rrf_k')::integer, 60);
  w_vec    double precision := coalesce((cfg #>> '{weights,vector}')::double precision, 1.0);
  w_fts    double precision := coalesce((cfg #>> '{weights,fts}')::double precision, 1.0);
  w_trg    double precision := coalesce((cfg #>> '{weights,trigram}')::double precision, 0.5);
  pool     integer := coalesce((cfg ->> 'candidates')::integer, 60);
  snip     integer := coalesce((cfg ->> 'snippet_chars')::integer, 260);
  trg_min  real    := coalesce((cfg ->> 'trigram_min_similarity')::real, 0.45);
  syn_min  real    := coalesce((cfg ->> 'synonym_fuzzy_min_similarity')::real, 0.6);
  lim      integer := least(greatest(coalesce(result_limit, 20), 1), coalesce((cfg ->> 'max_limit')::integer, 50));

  qn           text   := btrim(regexp_replace(lower(coalesce(query_text, '')), '[^[:alnum:]]+', ' ', 'g'));
  tokens       text[] := case when qn = '' then '{}'::text[] else string_to_array(qn, ' ') end;
  long_tokens  text[];
  syn_terms    text[];
  ws_query     text;

  f_sources  text[] := case when filters ? 'sources'    then array(select jsonb_array_elements_text(filters -> 'sources'))    end;
  f_crops    text[] := case when filters ? 'crops'      then array(select jsonb_array_elements_text(filters -> 'crops')) || array['general'] end;
  f_types    text[] := case when filters ? 'doc_types'  then array(select jsonb_array_elements_text(filters -> 'doc_types'))  end;
  f_cats     text[] := case when filters ? 'categories' then array(select jsonb_array_elements_text(filters -> 'categories')) end;
  f_vars     text[] := case when filters ? 'varieties'  then array(select jsonb_array_elements_text(filters -> 'varieties'))  end;
  f_roots    text[] := case when filters ? 'rootstocks' then array(select jsonb_array_elements_text(filters -> 'rootstocks')) end;
  f_media    text[] := case when filters ? 'media'      then array(select jsonb_array_elements_text(filters -> 'media'))      end;
  f_years    numeric[] := case when filters ? 'years'   then array(select (jsonb_array_elements_text(filters -> 'years'))::numeric) end;
  f_no_low   boolean := coalesce((filters ->> 'exclude_low_info')::boolean, false);

  hl_start text := chr(57344);  -- U+E000
  hl_stop  text := chr(57345);  -- U+E001
  hl_words integer := greatest(8, snip / 6);
begin
  if qn = '' and query_embedding is null then
    return;
  end if;
  long_tokens := array(select t from unnest(tokens) t where length(t) >= 4);

  -- Query expansion: every synonym group that the query mentions (exact phrase) or nearly mentions
  -- (spelling similarity >= syn_min on words of 4+ letters) contributes all its variants.
  select array_agg(distinct x.nv) into syn_terms
  from (
    select btrim(regexp_replace(lower(v), '[^[:alnum:]]+', ' ', 'g')) as nv
    from public.synonyms s
    cross join lateral unnest(s.variants || lower(s.canonical)) as v
    where exists (
      select 1
      from unnest(s.variants || lower(s.canonical)) sv
      where position(' ' || btrim(regexp_replace(lower(sv), '[^[:alnum:]]+', ' ', 'g')) || ' ' in ' ' || qn || ' ') > 0
         or exists (select 1 from unnest(long_tokens) t
                    where similarity(btrim(regexp_replace(lower(sv), '[^[:alnum:]]+', ' ', 'g')), t) >= syn_min)
    )
  ) x
  where x.nv <> '';

  -- websearch syntax: words are OR-ed (ranking rewards more matches), synonym variants are quoted phrases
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
    select d.id, d.fts, d.fts_config, d.embedding, d.question, d.text_clean
    from public.documents d
    join public.sources s on s.id = d.source_id
    left join public.videos v on v.id = d.media_id
    where not d.is_hidden and not s.is_hidden and (v.id is null or not v.is_hidden)
      and (f_sources is null or d.source_id = any (f_sources))
      and (f_crops   is null or d.crops && f_crops)
      and (f_types   is null or d.doc_type = any (f_types))
      and (f_cats    is null or d.categories && f_cats)
      and (f_vars    is null or d.varieties && f_vars)
      and (f_roots   is null or d.rootstocks && f_roots)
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
  fused as (
    select u.id, sum(u.s) as sc, array_agg(distinct u.b order by u.b) as matched
    from (
      select v.id, w_vec / (rrf_k + v.rk) as s, 'vector'::text as b from vec v
      union all select f.id, w_fts / (rrf_k + f.rk), 'fts' from fts f
      union all select g.id, w_trg / (rrf_k + g.rk), 'trigram' from trg g
    ) u
    group by u.id
    order by sum(u.s) desc
    limit lim
  )
  select d.id, d.source_id, s.name, d.source_doc_id, d.doc_type, d.url,
         v.source_media_id, v.title, d.timestamp_start, d.timestamp_end, d.date, d.date_approx, d.speaker,
         d.crops, d.categories, d.varieties, d.rootstocks, d.low_info,
         left(
           ts_headline(d.fts_config::regconfig, d.text_clean, coalesce(t.q, ''::tsquery),
             format('MaxFragments=1, MaxWords=%s, MinWords=%s, StartSel=%s, StopSel=%s',
                    hl_words, hl_words / 2, hl_start, hl_stop)),
           snip + 8) as snippet,
         f.sc as score, f.matched
  from fused f
  join public.documents d on d.id = f.id
  join public.sources s on s.id = d.source_id
  left join public.videos v on v.id = d.media_id
  left join tq t on t.c = d.fts_config
  order by f.sc desc, d.id;
end;
$fn$;

comment on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) is
  'Hybrid search (vector + full-text + trigram, RRF). Returns metadata and a snippet from answers/fragments only. Highlight sentinels: U+E000/U+E001.';

revoke all on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) from public;
grant execute on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb)
  to anon, authenticated, service_role;
