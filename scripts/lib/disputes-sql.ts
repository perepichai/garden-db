// SQL of the dispute import step. Text goes through the caller's quoting helpers (dollar quoting).
import type { PreparedDispute } from './disputes.ts';

export interface SqlQuote {
  str: (v: unknown) => string;
  arr: (a: string[]) => string;
  json: (v: unknown) => string;
}

/**
 * Upsert by (topic, crop). The import never publishes: a new or CHANGED dispute (its text, or its set of linked records
 * and carriers) is a draft (or dropped); an unchanged published one stays published. The links of THIS source are rebuilt each time (links to other sources stay).
 */
export const disputesSql = (sourceId: string, disputes: readonly PreparedDispute[], q: SqlQuote): string => {
  const { str, arr, json } = q;
  const sid = str(sourceId);
  const rows = disputes.map(
    (d) =>
      `(${str(d.topic)}, ${str(d.crop)}, ${json(d.versions.map((v) => ({ ...v, source_id: sourceId, handbook_section: d.section })))}, ` +
      `${str(d.status)}, ${str(d.resolution)}, ${str(d.caption)}, ${str(d.publication)}, ${str(d.review_reason)})`,
  );
  const upsert = `insert into public.disputes as t (topic, crop, versions, status, resolution, caption, publication_status, review_reason) values
${rows.join(',\n')}
on conflict (topic, coalesce(crop, '')) do update set
  versions = excluded.versions, status = excluded.status, resolution = excluded.resolution, caption = excluded.caption, review_reason = excluded.review_reason,
  publication_status = case
    when excluded.publication_status = 'dropped' then 'dropped'
    when t.publication_status = 'published' and t.versions = excluded.versions and t.status = excluded.status
         and t.resolution is not distinct from excluded.resolution and t.caption is not distinct from excluded.caption then 'published'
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
 * Publishes the approved drafts of one source's review. A dispute without a visible linked record that can be cited
 * (not hidden, not low_info) stays a draft; a settled one also needs such a record carrying the resolution.
 */
export const publishSql = (approved: readonly PreparedDispute[], q: SqlQuote): string => {
  const keys = approved.map((d) => `(${q.str(d.topic)}, ${q.str(d.crop ?? '')})`).join(',\n  ');
  const usable = `select 1 from public.dispute_documents l join public.documents x on x.id = l.document_id
      join public.sources s on s.id = x.source_id left join public.videos v on v.id = x.media_id
     where l.dispute_id = t.id and not x.is_hidden and not x.low_info and not s.is_hidden and not coalesce(v.is_hidden, false)`;
  return `update public.disputes t set publication_status = 'published'
where t.publication_status = 'draft' and (t.topic, coalesce(t.crop, '')) in (
  ${keys})
  and exists (${usable})
  and (t.status = 'open' or exists (${usable} and l.is_resolution));`;
};
