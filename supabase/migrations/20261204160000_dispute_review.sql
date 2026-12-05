-- The owner's review of the contradictions (CLAUDE.md Stage 1.4):
--   * status: open | resolved (clarified) | conditional (depends on conditions); a settled one carries a public line;
--   * publication: draft | published | dropped (kept with the reason, so a re-import does not recreate it as new);
--   * a settled dispute may replace the default caption of its line (e.g. «Змінювалося з часом:»);
--   * a link can be marked as the record that carries the resolution.

alter table public.disputes drop constraint disputes_status_check;
alter table public.disputes add constraint disputes_status_check check (status in ('open', 'resolved', 'conditional'));
alter table public.disputes drop constraint disputes_publication_status_check;
alter table public.disputes add constraint disputes_publication_status_check
  check (publication_status in ('draft', 'published', 'dropped'));
alter table public.disputes
  add column resolution    text check (resolution is null or length(resolution) <= 400),
  add column caption       text check (caption is null or length(caption) <= 40),
  add column topic_match   text[] not null default '{}',
  add column review_reason text;
alter table public.disputes add constraint disputes_line_not_blank
  check ((resolution is null or resolution ~ '[^\s\u00a0\u200b-\u200f\u2028\u2029\u2060\ufeff]') and (caption is null or caption ~ '[^\s\u00a0\u200b-\u200f\u2028\u2029\u2060\ufeff]'));
-- a published settled dispute has its line and the expressions that say which claims it is about
alter table public.disputes add constraint disputes_settled_needs_line
  check (publication_status <> 'published' or status = 'open' or (resolution is not null and cardinality(topic_match) > 0));
comment on column public.disputes.resolution is 'Public line of a resolved / conditional dispute.';
comment on column public.disputes.caption is 'Optional caption of the public line; null = the default for the status.';
comment on column public.disputes.topic_match is 'Expressions (all must match) a claim needs to be about a settled dispute (internal).';
comment on column public.disputes.review_reason is 'Owner review note (internal, never granted to anon).';
grant select (resolution, caption) on public.disputes to anon, authenticated;

alter table public.dispute_documents add column is_resolution boolean not null default false;
-- The core schema granted SELECT on the whole table, which would expose every column added later. Anon needs only the
-- pairs; `is_resolution` is internal (`ask` reads it as the owner of the SECURITY DEFINER function).
revoke select on public.dispute_documents from anon, authenticated;
grant select (dispute_id, document_id) on public.dispute_documents to anon, authenticated;

-- A settled dispute (its public line) is visible only while EVERY record that carries the resolution is visible and
-- citable (and there is at least one); hiding any of them hides the line, and with it the dispute.
create or replace function private.dispute_visible(p_id bigint)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.disputes x
                     where x.id = p_id and x.publication_status = 'published'
                       and exists (select 1 from public.dispute_documents dd
                                   where dd.dispute_id = x.id and private.doc_visible(dd.document_id))
                       and (x.status = 'open'
                            or (x.resolution ~ '\S'
                                and exists (select 1 from public.dispute_documents dd
                                            where dd.dispute_id = x.id and dd.is_resolution)
                                and not exists (select 1 from public.dispute_documents dd
                                                join public.documents d on d.id = dd.document_id
                                                where dd.dispute_id = x.id and dd.is_resolution
                                                  and (d.low_info or not private.doc_visible(d.id)))))) $$;

-- `ask`: the same context as before, plus the line of a settled dispute and the visible records that carry it.
create or replace function public.ask_context(p_ids bigint[], p_neighbors integer default 1)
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
    ),
    disputed as (
      select x.id, x.topic, x.crop, x.status, x.versions, x.resolution, x.caption, x.topic_match
      from public.disputes x
      where private.dispute_visible(x.id)
        -- the whole context: a dispute linked to a neighbouring fragment reaches the model too
        and exists (select 1 from public.dispute_documents dd join wanted w on w.id = dd.document_id where dd.dispute_id = x.id)
    ),
    carrying as (
      select dd.dispute_id, dd.document_id as id
      from public.dispute_documents dd join disputed x on x.id = dd.dispute_id join public.documents d on d.id = dd.document_id
      where dd.is_resolution and x.status <> 'open' and not d.low_info and private.doc_visible(dd.document_id)
    ),
    record as (
      select d.id, jsonb_build_object(
               'id', d.id, 'source_id', d.source_id, 'source_name', s.name, 'doc_type', d.doc_type,
               'question', d.question, 'key_facts', d.key_facts, 'text_clean', d.text_clean, 'language', d.language,
               'url', d.url, 'media_title', v.title, 'timestamp_start', d.timestamp_start,
               'timestamp_end', d.timestamp_end, 'date', d.date, 'date_approx', d.date_approx,
               'speaker_roles', d.speaker_roles, 'crops', d.crops, 'content_hash', d.content_hash) as doc
      from public.documents d
      join public.sources s on s.id = d.source_id
      left join public.videos v on v.id = d.media_id
      where d.id in (select w.id from wanted w union select c.id from carrying c)
    )
    select jsonb_build_object(
      'documents', coalesce((
        select jsonb_agg(r.doc || jsonb_build_object('neighbor_of', w.neighbor_of) order by r.id)
        from wanted w join record r on r.id = w.id), '[]'::jsonb),
      'disputes', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'topic', x.topic, 'crop', x.crop, 'status', x.status, 'versions', x.versions,
                 'resolution', x.resolution, 'caption', x.caption, 'topic_match', x.topic_match,
                 'document_ids', (select jsonb_agg(dd.document_id order by dd.document_id) from public.dispute_documents dd
                                   where dd.dispute_id = x.id and private.doc_visible(dd.document_id)),
                 'resolution_documents', coalesce((select jsonb_agg(r.doc order by r.id)
                                   from carrying c join record r on r.id = c.id where c.dispute_id = x.id), '[]'::jsonb))
               order by x.id)
        from disputed x), '[]'::jsonb))
  );
end $$;
