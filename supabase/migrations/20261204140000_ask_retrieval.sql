-- Retrieval support for the Edge Function `ask` (CLAUDE.md «Agentic UI v1», Stage 3). Service role only.
--
--  * ask_embedding_reserve / ask_embedding_release: the query-embedding budget of `ask`. It spends the share of the
--    daily total that `search` leaves free (bucket embed_ask_day, already counted by gate_embedding_reserve) and shares
--    its lock and circuit breaker.
--  * ask_context: for the documents `search_documents` returned, the full records the model may use, the neighbouring
--    fragments of the same media item and the PUBLISHED disputes. Visibility is the anonymous one (private.doc_visible /
--    private.dispute_visible): hidden sources, videos and documents and draft disputes never leave the database.
--    The editor / thread notes (documents.context) are internal and are not returned.

-- ------------------------------------------------------------------ embedding budget of `ask` (atomic)
-- Status: ok | breaker | minute_cap | budget.
create function public.ask_embedding_reserve(p_minute_limit integer, p_ask_day_limit integer, p_total_day_limit integer)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  min_w timestamptz := date_trunc('minute', now());
  m integer; s integer; a integer;
begin
  perform pg_advisory_xact_lock(hashtext('gate_embedding_reserve')); -- the same lock as `search`: one shared total
  if exists (select 1 from public.rate_limits b
              where b.bucket = 'embed_breaker' and b.subject = '*' and b.window_start + make_interval(secs => b.count) > now()) then
    return 'breaker';
  end if;
  select coalesce(sum(r.count), 0) into m from public.rate_limits r where r.bucket = 'embed_ask_min' and r.subject = '*' and r.window_start = min_w;
  if m >= p_minute_limit then return 'minute_cap'; end if;
  select coalesce(sum(r.count), 0) into s from public.rate_limits r where r.bucket = 'embed_search_day' and r.subject = '*' and r.window_start = day_w;
  select coalesce(sum(r.count), 0) into a from public.rate_limits r where r.bucket = 'embed_ask_day' and r.subject = '*' and r.window_start = day_w;
  if a >= p_ask_day_limit or s + a >= p_total_day_limit then return 'budget'; end if;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('embed_ask_min', '*', min_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('embed_ask_day', '*', day_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  return 'ok';
end $$;

-- Gives a reservation back after a TRANSIENT failure (a request that failed before the provider counted it).
create function public.ask_embedding_release()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  min_w timestamptz := date_trunc('minute', now());
begin
  update public.rate_limits set count = greatest(count - 1, 0) where bucket = 'embed_ask_min' and subject = '*' and window_start = min_w;
  update public.rate_limits set count = greatest(count - 1, 0) where bucket = 'embed_ask_day' and subject = '*' and window_start = day_w;
end $$;

-- ------------------------------------------------------------------ context of one question
-- Returns {documents: [...], disputes: [...]}.
--   documents: the visible ones of p_ids plus, for transcript fragments, up to p_neighbors previous and next visible
--     fragments of the same media item. `neighbor_of` is null for a requested document, else the requested ids it
--     surrounds. Replies with no information of their own (low_info) are excluded.
--   disputes: published and visible disputes linked to a requested document, with their visible linked documents.
create function public.ask_context(p_ids bigint[], p_neighbors integer default 1)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_ids is null or cardinality(p_ids) > 50 or p_neighbors is null or p_neighbors < 0 or p_neighbors > 3 then
    raise exception 'invalid context arguments';
  end if;
  return (
    with hit as (
      select d.id, d.doc_type, d.media_id, d.timestamp_start
      from public.documents d
      where d.id = any (p_ids) and not d.low_info and private.doc_visible(d.id)
    ),
    near as (
      select n.id, h.id as of_id
      from hit h
      cross join lateral (
        (select d.id from public.documents d
          where d.media_id = h.media_id and d.doc_type = 'transcript' and d.timestamp_start < h.timestamp_start
            and not d.low_info and private.doc_visible(d.id)
          order by d.timestamp_start desc, d.id desc limit p_neighbors)
        union all
        (select d.id from public.documents d
          where d.media_id = h.media_id and d.doc_type = 'transcript' and d.timestamp_start > h.timestamp_start
            and not d.low_info and private.doc_visible(d.id)
          order by d.timestamp_start, d.id limit p_neighbors)
      ) n
      where h.doc_type = 'transcript' and h.media_id is not null and h.timestamp_start is not null
    ),
    wanted as (
      select h.id, null::jsonb as neighbor_of from hit h
      union all
      select n.id, jsonb_agg(n.of_id order by n.of_id) from near n
      where n.id not in (select h.id from hit h)
      group by n.id
    )
    select jsonb_build_object(
      'documents', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', d.id, 'source_id', d.source_id, 'source_name', s.name, 'doc_type', d.doc_type,
                 'question', d.question, 'key_facts', d.key_facts, 'text_clean', d.text_clean, 'language', d.language,
                 'url', d.url, 'media_title', v.title, 'timestamp_start', d.timestamp_start,
                 'timestamp_end', d.timestamp_end, 'date', d.date, 'date_approx', d.date_approx,
                 'speaker_roles', d.speaker_roles, 'crops', d.crops, 'content_hash', d.content_hash,
                 'neighbor_of', w.neighbor_of) order by d.id)
        from wanted w
        join public.documents d on d.id = w.id
        join public.sources s on s.id = d.source_id
        left join public.videos v on v.id = d.media_id), '[]'::jsonb),
      'disputes', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'topic', x.topic, 'crop', x.crop, 'status', x.status, 'versions', x.versions,
                 'document_ids', (select jsonb_agg(dd.document_id order by dd.document_id) from public.dispute_documents dd
                                   where dd.dispute_id = x.id and private.doc_visible(dd.document_id))) order by x.id)
        from public.disputes x
        where private.dispute_visible(x.id)
          and exists (select 1 from public.dispute_documents dd join hit h on h.id = dd.document_id
                       where dd.dispute_id = x.id)), '[]'::jsonb))
  );
end $$;

-- ------------------------------------------------------------------ grants: service role only, explicit
revoke all on function public.ask_embedding_reserve(integer, integer, integer) from public, anon, authenticated;
revoke all on function public.ask_embedding_release() from public, anon, authenticated;
revoke all on function public.ask_context(bigint[], integer) from public, anon, authenticated;
grant execute on function public.ask_embedding_reserve(integer, integer, integer) to service_role;
grant execute on function public.ask_embedding_release() to service_role;
grant execute on function public.ask_context(bigint[], integer) to service_role;
