-- Search quality, round 2 (owner-approved: typo tests + a CONFIGURABLE variety-name boost).
--  * edit-distance matching of query words to synonym variants (fuzzystrmatch): catches «лапинз» -> «лапинс»,
--    «кордиа» -> «кордия», «фолфир» -> «фолфер» which trigram similarity alone (0.4-0.55) misses;
--  * new fused branch `entity`: documents tagged with a variety/rootstock that the query names (exactly or by
--    typo) get an extra RRF contribution. Weight = settings.search.weights.entity (default 0 = OFF),
--    overridable per call through `options`, so before/after can be compared on the same data.
-- Same signature and grants as before.

create extension if not exists fuzzystrmatch with schema extensions;

update public.settings
set value = jsonb_set(value, '{weights,entity}', '0'::jsonb, true), updated_at = now()
where key = 'search';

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

  -- Query expansion. A synonym group is "mentioned" by the query when
  --   (a) the query contains one of its variants as an exact phrase, or
  --   (b) a query word (4+ letters) is spelled almost like a variant: trigram similarity >= syn_min, or
  --       edit distance <= 1 (variant of 5-7 letters) / <= 2 (8+ letters), single-word variants only.
  -- All variants of a mentioned group are added to the text query; variety/rootstock groups also feed `entity`.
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
    select d.id, d.fts, d.fts_config, d.embedding, d.question, d.text_clean, d.varieties, d.rootstocks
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
  ent_s as (
    select b.id,
           (select count(*) from unnest(b.varieties || b.rootstocks) e where e = any (ent_names)) as n,
           coalesce(ts_rank_cd(b.fts, t.q, 32), 0) as r
    from base b left join tq t on t.c = b.fts_config
    where w_ent > 0 and ent_names is not null and (b.varieties || b.rootstocks) && ent_names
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
