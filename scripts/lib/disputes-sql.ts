// SQL of the dispute import step. Text goes through the caller's quoting helpers (dollar quoting).
import type { PreparedDispute } from './disputes.ts';

export interface SqlQuote {
  str: (v: unknown) => string;
  arr: (a: string[]) => string;
  json: (v: unknown) => string;
}

/** The versions as stored: each one names its source and the section of the source's material. */
const storedVersions = (sourceId: string, d: PreparedDispute) => d.versions.map((v) => ({ ...v, source_id: sourceId, handbook_section: d.section }));

/** A link as one comparable key: the record's stable number / id, and whether it carries the resolution. */
const linkKeys = (d: PreparedDispute): string[] => [
  ...new Set([
    ...d.answer_nos.map((n) => `a:${n}${d.resolution_answer_nos.includes(n) ? ' (resolution)' : ''}`),
    ...d.fragment_ids.map((f) => `t:${f}${d.resolution_fragment_ids.includes(f) ? ' (resolution)' : ''}`),
  ]),
];

/**
 * Aborts the transaction unless the database holds EXACTLY the review being published: every approved dispute with the
 * same versions, status, line, caption, topic expressions and links of this source; nothing else of it published.
 */
export const verifySql = (sourceId: string, disputes: readonly PreparedDispute[], q: SqlQuote): string => {
  const { str, arr, json } = q;
  const sid = str(sourceId);
  const approved = disputes.filter((d) => d.approved);
  const expected = approved.map(
    (d) =>
      `(${str(d.topic)}, ${str(d.crop ?? '')}, ${json(storedVersions(sourceId, d))}, ${str(d.status)}, ${str(d.resolution)}::text, ` +
      `${str(d.caption)}::text, ${arr(d.topic_match)}, ${arr(linkKeys(d))})`,
  );
  const keys = approved.map((d) => `(${str(d.topic)}, ${str(d.crop ?? '')})`).join(', ');
  const all = disputes.map((d) => `(${str(d.topic)}, ${str(d.crop ?? '')})`).join(', ');
  const body = `declare report text;
begin
  with expected(topic, crop, versions, status, resolution, caption, topic_match, links) as (values
${expected.join(',\n')}
  ),
  compared as (
    select e.topic, e.links, t.id, a.links as actual,
      array_remove(array[
        case when t.id is null then 'missing in the database' end,
        case when t.publication_status = 'dropped' then 'dropped in the database' end,
        case when t.id is not null and t.versions is distinct from e.versions then 'versions differ' end,
        case when t.id is not null and t.status is distinct from e.status then 'status differs' end,
        case when t.id is not null and t.resolution is distinct from e.resolution then 'resolution differs' end,
        case when t.id is not null and t.caption is distinct from e.caption then 'caption differs' end,
        case when t.id is not null and t.topic_match is distinct from e.topic_match then 'topic_match differs' end,
        case when t.id is not null and a.links is distinct from array(select u from unnest(e.links) u order by u collate "C")
             then 'links differ (database: ' || array_to_string(a.links, ', ') || ' | review: ' || array_to_string(e.links, ', ') || ')' end
      ], null) as wrong
    from expected e
    left join public.disputes t on t.topic = e.topic and coalesce(t.crop, '') = e.crop
    left join lateral (
      select array(select k from (
        select distinct case when x.doc_type in ('answer', 'author_comment') then 'a:' || x.legacy_no
                             when x.doc_type = 'transcript' then 't:' || x.source_doc_id
                             else x.doc_type || ':' || x.source_doc_id end
               || case when l.is_resolution then ' (resolution)' else '' end as k
        from public.dispute_documents l join public.documents x on x.id = l.document_id
        where l.dispute_id = t.id and x.source_id = ${sid}) keys order by k collate "C") as links
    ) a on true
  ),
  extra as (
    select t.topic || ': published but not approved in the review' as line
    from public.disputes t
    where t.publication_status = 'published' and (t.topic, coalesce(t.crop, '')) not in (${keys})
      and ((t.topic, coalesce(t.crop, '')) in (${all})
           or exists (select 1 from public.dispute_documents l join public.documents x on x.id = l.document_id
                      where l.dispute_id = t.id and x.source_id = ${sid}))
  )
  select string_agg(line, E'\\n') into report from (
    select topic || ': ' || array_to_string(wrong, '; ') as line from compared where cardinality(wrong) > 0
    union all select line from extra
  ) lines;
  if report is not null then
    raise exception E'publish aborted, nothing published: the database differs from the approved review\\n%', report;
  end if;
end`;
  let n = 0;
  while (body.includes(`$verify${n}$`)) n++;
  return `do $verify${n}$\n${body}\n$verify${n}$;`;
};

/**
 * Upsert by (topic, crop). The import never publishes: a new or CHANGED dispute (its text, or its set of linked records
 * and carriers) is a draft (or dropped); an unchanged published one stays published. The links of THIS source are rebuilt each time (links to other sources stay).
 */
export const disputesSql = (sourceId: string, disputes: readonly PreparedDispute[], q: SqlQuote): string => {
  const { str, arr, json } = q;
  const sid = str(sourceId);
  const rows = disputes.map(
    (d) =>
      `(${str(d.topic)}, ${str(d.crop)}, ${json(storedVersions(sourceId, d))}, ` +
      `${str(d.status)}, ${str(d.resolution)}, ${str(d.caption)}, ${arr(d.topic_match)}, ${str(d.publication)}, ${str(d.review_reason)})`,
  );
  const upsert = `insert into public.disputes as t (topic, crop, versions, status, resolution, caption, topic_match, publication_status, review_reason) values
${rows.join(',\n')}
on conflict (topic, coalesce(crop, '')) do update set
  versions = excluded.versions, status = excluded.status, resolution = excluded.resolution, caption = excluded.caption, topic_match = excluded.topic_match, review_reason = excluded.review_reason,
  publication_status = case
    when excluded.publication_status = 'dropped' then 'dropped'
    when t.publication_status = 'published' and t.versions = excluded.versions and t.status = excluded.status
         and t.resolution is not distinct from excluded.resolution and t.caption is not distinct from excluded.caption and t.topic_match = excluded.topic_match then 'published'
    else 'draft' end;`;

  const linked = disputes.map((d) => {
    const own = `dd.topic = ${str(d.topic)} and coalesce(dd.crop, '') = ${str(d.crop ?? '')}`;
    const answers = `x.legacy_no = any(${arr(d.answer_nos)}) and x.doc_type in ('answer', 'author_comment')`;
    const fragments = `x.doc_type = 'transcript' and x.source_doc_id = any(${arr(d.fragment_ids)})`;
    const carries =
      `((x.doc_type in ('answer', 'author_comment') and x.legacy_no = any(${arr(d.resolution_answer_nos)})) ` +
      `or (x.doc_type = 'transcript' and x.source_doc_id = any(${arr(d.resolution_fragment_ids)})))`;
    // a published dispute whose evidence changes (records or the ones carrying the resolution) goes back to review
    return `update public.disputes dd set publication_status = 'draft'
where ${own} and dd.publication_status = 'published'
  and (select coalesce(jsonb_agg(jsonb_build_array(l.document_id, l.is_resolution) order by l.document_id), '[]'::jsonb)
         from public.dispute_documents l join public.documents x on x.id = l.document_id
        where l.dispute_id = dd.id and x.source_id = ${sid})
      is distinct from
      (select coalesce(jsonb_agg(jsonb_build_array(x.id, ${carries}) order by x.id), '[]'::jsonb)
         from public.documents x where x.source_id = ${sid} and ((${answers}) or (${fragments})));
delete from public.dispute_documents l using public.disputes dd, public.documents x
where l.dispute_id = dd.id and l.document_id = x.id and x.source_id = ${sid} and ${own};
insert into public.dispute_documents (dispute_id, document_id, is_resolution)
select dd.id, x.id, ${carries} from public.disputes dd join public.documents x on x.source_id = ${sid}
 and ((${answers}) or (${fragments}))
where ${own}
on conflict do nothing;`;
  });
  return `${upsert}\n${linked.join('\n')}`;
};

/**
 * Publishes the approved drafts of one source's review, in the same transaction as the check above. A dispute without a
 * visible linked record that can be cited (not hidden, not low_info) stays a draft; a settled one also needs a non-blank
 * line and ALL the records carrying it visible and citable.
 */
export const publishSql = (sourceId: string, disputes: readonly PreparedDispute[], q: SqlQuote): string => {
  const keys = disputes.filter((d) => d.approved).map((d) => `(${q.str(d.topic)}, ${q.str(d.crop ?? '')})`).join(',\n  ');
  const links = `select 1 from public.dispute_documents l join public.documents x on x.id = l.document_id
      join public.sources s on s.id = x.source_id left join public.videos v on v.id = x.media_id
     where l.dispute_id = t.id`;
  const citable = 'not x.is_hidden and not x.low_info and not s.is_hidden and not coalesce(v.is_hidden, false)';
  return `${verifySql(sourceId, disputes, q)}
update public.disputes t set publication_status = 'published'
where t.publication_status = 'draft' and (t.topic, coalesce(t.crop, '')) in (
  ${keys})
  and exists (${links} and ${citable})
  and (t.status = 'open' or (t.resolution ~ '\\S'
       and exists (${links} and l.is_resolution)
       and not exists (${links} and l.is_resolution and not (${citable}))));`;
};
