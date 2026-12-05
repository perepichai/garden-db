// The dispute rules that live in SQL, on every repo migration in an in-memory Postgres (PGlite): import, publish with its
// database-vs-review check, visibility of resolution lines, and the context of `ask`. Placeholder rows only; no network.
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { fuzzystrmatch } from '@electric-sql/pglite/contrib/fuzzystrmatch';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { disputesSql, publishSql, type SqlQuote } from '../../scripts/lib/disputes-sql.ts';
import { reviewDisputes, type PreparedDispute, type ReviewEntry } from '../../scripts/lib/disputes.ts';
import { finishAnswer } from '../functions/ask/answer.ts';
import { buildContext, type ContextDoc, type Dispute } from '../functions/ask/retrieval.ts';

const migrations = join(import.meta.dirname, '..', 'migrations');
const db = new PGlite({ extensions: { vector, pg_trgm, fuzzystrmatch, unaccent } });
const rows = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await db.query<T>(sql)).rows;
const ids: Record<string, number> = {};

const str = (v: unknown): string => (v == null ? 'null' : `$g$${String(v)}$g$`);
const q: SqlQuote = { str, arr: (a) => (a.length ? `array[${a.map(str).join(',')}]::text[]` : `'{}'::text[]`), json: (v) => `${str(JSON.stringify(v))}::jsonb` };

const FRAGMENTS = ['v@10', 'v@20', 'v@30', 'v@40'];
const record = (source_doc_id: string, doc_type: string, legacy_no: string | null = null) => ({ source_doc_id, doc_type, media_ref: doc_type === 'transcript' ? 'v' : null, text_clean: source_doc_id, key_facts: null, is_hidden: false, legacy_no });
const records = [...FRAGMENTS.map((f) => record(f, 'transcript')), record('c1', 'answer', '1'), record('c2', 'answer', '2')];

const found = ['Resolved', 'Conditional', 'Open'].map((topic) => ({ topic, crop: 'sweet_cherry', versions: [{ position: `${topic}: a / b` }], answer_nos: ['1'], video_nos: ['1'], video_ids: ['v'], section: '1' }));
const settled = (status: 'resolved' | 'conditional'): ReviewEntry => ({ decision: 'publish', status, fragments: ['v@10'], resolution: `Line of ${status}`, topic_match: ['alpha'], resolution_records: { answers: ['2'], fragments: ['v@30'] } });
const review: Record<string, ReviewEntry> = { Resolved: settled('resolved'), Conditional: settled('conditional'), Open: { decision: 'publish', status: 'open', fragments: ['v@40'] } };
const prepared = (change: Partial<Record<string, Partial<ReviewEntry>>> = {}): PreparedDispute[] =>
  reviewDisputes(found, Object.fromEntries(Object.entries(review).map(([k, v]) => [k, { ...v, ...change[k] }])), records).disputes;

const tx = async (sql: string): Promise<void> => {
  try {
    await db.exec(`begin;\n${sql}\ncommit;`);
  } catch (e) {
    await db.exec('rollback');
    throw e;
  }
};
const importIt = (d = prepared()) => tx(disputesSql('s', d, q));
const publish = (d = prepared()) => tx(publishSql('s', d, q));
const published = async (): Promise<string[]> => (await rows<{ topic: string }>("select topic from public.disputes where publication_status = 'published' order by topic")).map((r) => r.topic);
const as = async <T>(role: 'anon' | 'service_role', run: () => Promise<T>): Promise<T> => {
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
};
const anonTopics = () => as('anon', async () => (await rows<{ topic: string }>('select topic from public.disputes order by topic')).map((r) => r.topic));
const context = (...docs: number[]) =>
  as('service_role', async () => (await rows<{ j: { documents: ContextDoc[]; disputes: Dispute[] } }>(`select public.ask_context(array[${docs.join(',')}]::bigint[], 1) j`))[0]!.j);
const dispute = async (topic: string) => (await rows<{ id: number }>(`select id::int from public.disputes where topic = '${topic}'`))[0]!.id;

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create function public.rls_auto_enable() returns event_trigger language plpgsql as $f$ begin end $f$;
    create schema extensions; grant usage on schema extensions, public to anon, authenticated, service_role;
    alter database postgres set search_path = "$user", public, extensions; set search_path = "$user", public, extensions;`);
  for (const f of readdirSync(migrations).sort()) await db.exec(readFileSync(join(migrations, f), 'utf8'));
  await db.exec(`insert into public.sources (id, name, type) values ('s', 'Test source', 'other');
    insert into public.videos (source_id, source_media_id, title) values ('s', 'v', 'Video');`);
  for (const r of records) {
    const at = r.doc_type === 'transcript' ? Number(r.source_doc_id.split('@')[1]) : null;
    const [row] = await rows<{ id: number }>(
      `insert into public.documents (source_id, source_doc_id, legacy_no, doc_type, text_clean, key_facts, content_hash, url, media_id, timestamp_start)
       values ('s', '${r.source_doc_id}', ${str(r.legacy_no)}, '${r.doc_type}', 'alpha ${r.source_doc_id}', 'alpha', 'h${r.source_doc_id}', 'https://example.org/${r.source_doc_id}',
               ${r.media_ref ? '(select id from public.videos)' : 'null'}, ${at ?? 'null'}) returning id::int`,
    );
    ids[r.source_doc_id] = row!.id;
  }
});

beforeEach(async () => {
  await db.exec('update public.documents set is_hidden = false, low_info = false; delete from public.disputes;');
});

test('publishing: the database must hold exactly the approved review, else nothing is published', async () => {
  const differences: [string, () => Promise<unknown>, RegExp][] = [
    ['versions', () => db.exec(`update public.disputes set versions = '[]' where topic = 'Open'`), /Open: versions differ/],
    ['status', () => db.exec(`update public.disputes set status = 'conditional' where topic = 'Resolved'`), /Resolved: status differs/],
    ['line', () => db.exec(`update public.disputes set resolution = 'Other' where topic = 'Resolved'`), /Resolved: resolution differs/],
    ['caption', () => db.exec(`update public.disputes set caption = 'Other' where topic = 'Conditional'`), /Conditional: caption differs/],
    ['expressions', () => db.exec(`update public.disputes set topic_match = '{x}' where topic = 'Resolved'`), /Resolved: topic_match differs/],
    ['a missing link', async () => db.exec(`delete from public.dispute_documents where dispute_id = ${await dispute('Open')} and document_id = ${ids['v@40']}`), /Open: links differ/],
    ['an extra link', async () => db.exec(`insert into public.dispute_documents (dispute_id, document_id) values (${await dispute('Open')}, ${ids['v@20']})`), /Open: links differ/],
    ['a carrier flag', async () => db.exec(`update public.dispute_documents set is_resolution = false where dispute_id = ${await dispute('Resolved')} and document_id = ${ids['v@30']}`), /Resolved: links differ/],
    ['a missing dispute', () => db.exec(`delete from public.disputes where topic = 'Open'`), /Open: missing in the database/],
    ['an unapproved published one', () => db.exec(`insert into public.disputes (topic, versions, publication_status) values ('Stray', '[]', 'published'); insert into public.dispute_documents (dispute_id, document_id) select id, ${ids['c1']} from public.disputes where topic = 'Stray'`), /Stray: published but not approved/],
  ];
  for (const [name, change, message] of differences) {
    await db.exec('delete from public.disputes');
    await importIt();
    await change();
    const earlier = await published();
    await assert.rejects(publish(), (e: Error) => /publish aborted, nothing published/.test(e.message) && message.test(e.message), name);
    assert.deepEqual(await published(), earlier, name);
  }
  await db.exec('delete from public.disputes');
  await importIt();
  await publish();
  assert.deepEqual(await published(), ['Conditional', 'Open', 'Resolved']);
  await importIt();
  await publish(); // unchanged: still passes, still published
  assert.equal((await published()).length, 3);
});

test('a resolution line is shown only while ALL its carriers are visible and citable', async () => {
  await importIt();
  await publish();
  assert.deepEqual(await anonTopics(), ['Conditional', 'Open', 'Resolved']);
  for (const [doc, column] of [['v@30', 'is_hidden'], ['c2', 'is_hidden'], ['c2', 'low_info']] as const) {
    await db.exec(`update public.documents set ${column} = true where id = ${ids[doc]}`);
    assert.deepEqual(await anonTopics(), ['Open'], `${doc} ${column}`);
    const seen = (await context(ids['v@10']!, ids['v@40']!)).disputes.map((d) => d.topic);
    assert.deepEqual(seen, ['Open']);
    await db.exec(`update public.documents set ${column} = false where id = ${ids[doc]}`);
  }
  // a hidden record that carries nothing does not hide the line
  await db.exec(`update public.documents set is_hidden = true where id = ${ids['c1']}`);
  assert.equal((await anonTopics()).length, 3);
});

test('a blank line is no line: refused by the database, never published', async () => {
  const blank = prepared({ Resolved: { resolution: ' \n\t ' }, Conditional: { resolution: '' } });
  assert.deepEqual(blank.slice(0, 2).map((d) => d.resolution), [null, null]);
  await importIt(blank);
  await publish(blank);
  assert.deepEqual(await published(), ['Open']);
  for (const value of ["''", "'   '", "E'\\n\\t'", "U&'\\00A0'", "U&'\\200B'", "U&'\\FEFF'"]) {
    await assert.rejects(db.exec(`update public.disputes set resolution = ${value} where topic = 'Resolved'`), /disputes_line_not_blank/);
  }
  await assert.rejects(db.exec(`update public.disputes set publication_status = 'published' where topic = 'Conditional'`), /disputes_settled_needs_line/);
});

test('a dispute linked to a neighbouring fragment reaches ask, with its clarification', async () => {
  // only v@10 and v@30 are linked to «Resolved»; v@20 is found, v@10 and v@30 are its neighbours
  await importIt();
  await publish();
  const hit = ids['v@20']!;
  const found = await context(hit);
  assert.ok(!found.documents.some((d) => d.id === hit && d.neighbor_of));
  const d = found.disputes.find((x) => x.topic === 'Resolved')!;
  assert.ok(d, 'the dispute of a neighbour');
  assert.ok(!d.document_ids.includes(hit));
  const entries = buildContext([hit], found.documents);
  const neighbour = entries.findIndex((e) => e.doc.id === ids['v@10']) + 1;
  const out = finishAnswer(
    { claims: [{ id: 'c1', text: 'alpha value', source_ids: [neighbour] }], blocks: [{ view: 'answer', props: { claim_ids: ['c1'] } }] },
    { entries, disputes: found.disputes, synonyms: [], question: 'alpha' },
  ).answer;
  assert.deepEqual(out.clarifications!.map((x) => x.text), ['Line of resolved', 'Line of conditional']);
});

test('anon never reads the internal columns', async () => {
  for (const sql of ['select topic_match from public.disputes', 'select review_reason from public.disputes', 'select is_resolution from public.dispute_documents']) {
    await assert.rejects(as('anon', () => rows(sql)), /permission denied/);
  }
});
