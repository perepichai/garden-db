// Usage: node scripts/db-import.ts <source_id> [--dry-run]
// Pipeline step 2: prepared/*.jsonl -> Supabase. Idempotent: records are upserted by
// (source_id, source_doc_id); re-running updates, never duplicates; other sources are never touched.
// The corpus never leaves this machine except into YOUR Supabase project: SQL files are generated
// locally under data/<source_id>/prepared/sql/ (gitignored) and run through the linked Supabase CLI
// (`supabase db query --remote -f`), so no database password or service key is needed here.
// Checkpoint: prepared/import-checkpoint.json (a file is skipped when its content hash was already applied).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const sourceId = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
if (!sourceId) { console.error('Usage: node scripts/db-import.ts <source_id> [--dry-run]'); process.exit(1); }

const root = resolve(import.meta.dirname, '..');
const prepared = join(root, 'data', sourceId, 'prepared');
const sqlDir = join(prepared, 'sql');
const ckPath = join(prepared, 'import-checkpoint.json');
mkdirSync(sqlDir, { recursive: true });

const readJsonl = (f: string): any[] => readFileSync(join(prepared, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const source = JSON.parse(readFileSync(join(prepared, 'source.json'), 'utf8'));
const videos = readJsonl('videos.jsonl');
const docs = readJsonl('documents.jsonl');
const disputes = JSON.parse(readFileSync(join(prepared, 'disputes.json'), 'utf8'));

// ---- SQL literals -----------------------------------------------------------------------------
// Text goes into dollar-quoted strings; the tag is chosen so it can never occur inside the data.
const allText = JSON.stringify([videos, docs, disputes, source]);
let n = 0;
let tag = '$g0$';
while (allText.includes(tag)) tag = `$g${++n}$`;
const str = (v: unknown) => (v == null ? 'null' : `${tag}${String(v)}${tag}`);
const num = (v: unknown) => (v == null ? 'null' : String(Number(v)));
const bool = (v: unknown) => (v ? 'true' : 'false');
const arr = (a: string[]) => (a?.length ? `array[${a.map(str).join(',')}]::text[]` : `'{}'::text[]`);
const json = (v: unknown) => `${str(JSON.stringify(v))}::jsonb`;
const sid = str(sourceId);

// ---- statements ---------------------------------------------------------------------------------
const stmts: { name: string; sql: string }[] = [];

stmts.push({
  name: '01_source',
  sql: `insert into public.sources (id, name, type, url, language, crops, attribution_text, permission_status, collected_at)
values (${str(source.id)}, ${str(source.name)}, ${str(source.type)}, ${str(source.url)}, ${arr(source.language)}, ${arr(source.crops)},
  ${str(source.attribution_text)}, ${str(source.permission_status)}, ${source.collected_at ? str(source.collected_at) + '::date' : 'null'})
on conflict (id) do update set name = excluded.name, type = excluded.type, url = excluded.url, language = excluded.language,
  crops = excluded.crops, attribution_text = excluded.attribution_text, collected_at = excluded.collected_at;
-- permission_status, is_hidden and notes are owner-controlled: never overwritten by an import.`,
});

const videoRows = videos.map((v) =>
  `(${sid}, ${str(v.source_media_id)}, ${str(v.title)}, ${str(v.url)}, ${str(v.kind)}, ${v.published_at ? str(v.published_at) + '::date' : 'null'}, ${json(v.meta)})`);
stmts.push({
  name: '02_videos',
  sql: `insert into public.videos (source_id, source_media_id, title, url, kind, published_at, meta) values
${videoRows.join(',\n')}
on conflict (source_id, source_media_id) do update set title = excluded.title, url = excluded.url, kind = excluded.kind,
  published_at = excluded.published_at, meta = excluded.meta;`,
});

const docRow = (d: any) =>
  `(${sid}, ${str(d.source_doc_id)}, ${str(d.legacy_no)}, ${str(d.doc_type)}, ${str(d.question)}, ${str(d.text_original)}, ${str(d.text_clean)},
 ${str(d.key_facts)}, ${str(d.context)}, ${bool(d.low_info)}, ${arr(d.crops)}, ${arr(d.categories)}, ${arr(d.varieties)}, ${arr(d.rootstocks)}, ${arr(d.varieties_derived)}, ${arr(d.rootstocks_derived)}, ${arr(d.terms)},
 ${str(d.language)}, ${str(d.fts_config)}, ${d.media_ref ? `(select id from public.videos where source_id = ${sid} and source_media_id = ${str(d.media_ref)})` : 'null'},
 ${str(d.url)}, ${num(d.timestamp_start)}, ${num(d.timestamp_end)}, ${d.date ? str(d.date) + '::date' : 'null'}, ${bool(d.date_approx)},
 ${str(d.speaker)}, ${str(d.content_hash)}, ${bool(d.is_hidden)})`;
const DOC_COLS = `source_id, source_doc_id, legacy_no, doc_type, question, text_original, text_clean, key_facts, context, low_info,
 crops, categories, varieties, rootstocks, varieties_derived, rootstocks_derived, terms, language, fts_config, media_id, url, timestamp_start, timestamp_end, date,
 date_approx, speaker, content_hash, is_hidden`;
// embedding_* columns and owner-controlled is_hidden are preserved: hidden stays hidden once set.
const DOC_UPSERT = `on conflict (source_id, source_doc_id) do update set legacy_no = excluded.legacy_no, doc_type = excluded.doc_type,
 question = excluded.question, text_original = excluded.text_original, text_clean = excluded.text_clean, key_facts = excluded.key_facts,
 context = excluded.context, low_info = excluded.low_info, crops = excluded.crops, categories = excluded.categories,
 varieties = excluded.varieties, rootstocks = excluded.rootstocks, varieties_derived = excluded.varieties_derived,
 rootstocks_derived = excluded.rootstocks_derived, terms = excluded.terms, language = excluded.language,
 fts_config = excluded.fts_config, media_id = excluded.media_id, url = excluded.url, timestamp_start = excluded.timestamp_start,
 timestamp_end = excluded.timestamp_end, date = excluded.date, date_approx = excluded.date_approx, speaker = excluded.speaker,
 content_hash = excluded.content_hash, is_hidden = public.documents.is_hidden or excluded.is_hidden;`;

const MAX_FILE = 700_000; // bytes of SQL per file
let batch: string[] = [];
let size = 0;
let part = 0;
const flush = () => {
  if (!batch.length) return;
  stmts.push({ name: `03_documents_${String(++part).padStart(2, '0')}`, sql: `insert into public.documents (${DOC_COLS}) values\n${batch.join(',\n')}\n${DOC_UPSERT}` });
  batch = []; size = 0;
};
for (const d of docs) {
  const r = docRow(d);
  if (size + r.length > MAX_FILE) flush();
  batch.push(r); size += r.length;
}
flush();

// hidden near-duplicates point to the kept version
const dupUpdates = docs.filter((d) => d.duplicate_of).map((d) =>
  `update public.documents h set duplicate_of = k.id from public.documents k
 where h.source_id = ${sid} and h.source_doc_id = ${str(d.source_doc_id)} and k.source_id = ${sid} and k.source_doc_id = ${str(d.duplicate_of)};`);
if (dupUpdates.length) stmts.push({ name: '04_duplicates', sql: dupUpdates.join('\n') });

// disputes (+ links to the documents they refer to)
if (disputes.length) {
  const dRows = disputes.map((d: any) =>
    `(${str(d.topic)}, ${str(d.crop)}, ${json(d.versions.map((v: any) => ({ ...v, source_id: sourceId, handbook_section: d.section })))}, ${str(d.status)})`);
  stmts.push({
    name: '05_disputes',
    sql: `insert into public.disputes (topic, crop, versions, status) values\n${dRows.join(',\n')}
on conflict (topic, coalesce(crop, '')) do update set versions = excluded.versions;
${disputes.map((d: any) => `insert into public.dispute_documents (dispute_id, document_id)
select dd.id, x.id from public.disputes dd join public.documents x on x.source_id = ${sid}
 and ( (x.legacy_no = any(${arr(d.answer_nos)}) and x.doc_type in ('answer', 'author_comment'))
    or (x.doc_type = 'transcript' and not x.is_hidden and x.media_id in
        (select v.id from public.videos v where v.source_id = ${sid} and v.source_media_id = any(${arr(d.video_ids)}))) )
where dd.topic = ${str(d.topic)} and coalesce(dd.crop, '') = ${str(d.crop ?? '')}
on conflict do nothing;`).join('\n')}`,
  });
}

// synonyms (shared vocabulary; upsert by (type, canonical, crop); removed groups need a migration)
const synPath = join(prepared, 'synonyms.json');
if (existsSync(synPath)) {
  const syn: { entity_type: string; canonical: string; crop: string | null; variants: string[] }[] = JSON.parse(readFileSync(synPath, 'utf8'));
  stmts.push({
    name: '06_synonyms',
    sql: `insert into public.synonyms (entity_type, canonical, variants, crop) values
${syn.map((g) => `(${str(g.entity_type)}, ${str(g.canonical)}, ${arr(g.variants)}, ${str(g.crop)})`).join(',\n')}
on conflict (entity_type, canonical, coalesce(crop, '')) do update set variants = excluded.variants;`,
  });
}

// ---- run ----------------------------------------------------------------------------------------
const checkpoint: Record<string, string> = existsSync(ckPath) ? JSON.parse(readFileSync(ckPath, 'utf8')) : {};
let applied = 0;
let skipped = 0;
for (const s of stmts) {
  const file = join(sqlDir, `${s.name}.sql`);
  const body = `begin;\n${s.sql}\ncommit;\n`;
  writeFileSync(file, body);
  const hash = createHash('sha256').update(body).digest('hex');
  if (checkpoint[s.name] === hash) { skipped++; console.log(`skip   ${s.name} (already applied)`); continue; }
  if (dryRun) { console.log(`dry    ${s.name} (${(body.length / 1024).toFixed(0)} KB)`); continue; }
  console.log(`apply  ${s.name} (${(body.length / 1024).toFixed(0)} KB)`);
  execFileSync('npx', ['supabase', 'db', 'query', '--remote', '--yes', '-f', file], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], shell: true });
  checkpoint[s.name] = hash;
  writeFileSync(ckPath, JSON.stringify(checkpoint, null, 2)); // checkpoint after every step
  applied++;
}
console.log(`done: ${applied} applied, ${skipped} skipped${dryRun ? ' (dry run)' : ''}`);
