// Usage: node --env-file=.env scripts/embed.ts <source_id> [--dry-run] [--embed-only]
// Pipeline step 3: embeddings (Gemini free tier only), then write them to Supabase.
//   1) embed every ACTIVE document whose input text changed (or has no vector yet), in paced batches;
//      results are appended to data/<source_id>/prepared/embeddings-cache.jsonl (gitignored) after EVERY batch,
//      so an interruption resumes where it stopped and a rebuilt database never needs the API again;
//   2) write vectors to the database through generated SQL files run by the linked Supabase CLI
//      (no DB password / service key here); each file is skipped when already applied (checkpoint).
// Hidden documents (duplicates, takedowns) are never embedded. low_info documents ARE embedded
// (searchable); the AI layer excludes them later.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { aiConfig } from '../supabase/functions/_shared/ai.config.ts';

const cfg = aiConfig.embedding;
const sourceId = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
const embedOnly = process.argv.includes('--embed-only');
const applyOnly = process.argv.includes('--apply-only'); // skip the API, write what is already in the cache
const allowPartial = process.argv.includes('--allow-partial'); // write the vectors that exist, even if some are missing
if (!sourceId) { console.error('Usage: node --env-file=.env scripts/embed.ts <source_id> [--dry-run] [--embed-only]'); process.exit(1); }
const key = process.env.GEMINI_API_KEY;
if (!key && !dryRun) { console.error('GEMINI_API_KEY is missing (create .env from .env.example)'); process.exit(1); }

const root = resolve(import.meta.dirname, '..');
const prepared = join(root, 'data', sourceId, 'prepared');
const cachePath = join(prepared, 'embeddings-cache.jsonl');
const sqlDir = join(prepared, 'sql-embeddings');
const ckPath = join(prepared, 'embed-checkpoint.json');
mkdirSync(sqlDir, { recursive: true });

const docs: any[] = readFileSync(join(prepared, 'documents.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const active = docs.filter((d) => !d.is_hidden);

// What is embedded: replies = question + answer (+ thread context); fragments = fragment text.
// Commenter text is used only internally for the vector, never shown publicly.
// Embedding input (owner decision, Phase A3): the summary line + the scrubbed text (+ the scrubbed question for
// replies). NEVER the thread context: it is internal-only and holds other commenters' words.
const inputText = (d: any): string =>
  [d.key_facts, d.doc_type === 'transcript' ? null : d.question, d.text_clean].filter(Boolean).join('\n').slice(0, cfg.maxInputChars);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const inputHash = (d: any) => sha([cfg.model, cfg.version, cfg.dimensions, inputText(d)].join('\u0001'));

type CacheRow = { id: string; h: string; m: string; v: string; dim: number; vec: number[] };
const cache = new Map<string, CacheRow>(); // latest entry per source_doc_id wins
if (existsSync(cachePath)) {
  for (const line of readFileSync(cachePath, 'utf8').split('\n')) if (line) { const r: CacheRow = JSON.parse(line); cache.set(r.id, r); }
}
const todo = active.filter((d) => cache.get(d.source_doc_id)?.h !== inputHash(d));
console.log(`active documents: ${active.length} | hidden (skipped): ${docs.length - active.length} | already embedded (cache): ${active.length - todo.length} | to embed: ${todo.length}`);
console.log(`model: ${cfg.model} | dims: ${cfg.dimensions} | version: ${cfg.version} | batch ${cfg.batchSize}, pause ${cfg.pauseMsBetweenBatches / 1000}s`);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
class QuotaExhausted extends Error {
  seconds: number;
  constructor(seconds: number) { super(`daily quota exhausted, retry in ${seconds}s`); this.seconds = seconds; }
}
const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:batchEmbedContents`;

async function embedBatch(texts: string[], attempt = 0): Promise<number[][]> {
  const body = {
    requests: texts.map((t) => ({
      model: `models/${cfg.model}`, content: { parts: [{ text: t }] },
      taskType: cfg.documentTask, outputDimensionality: cfg.dimensions,
    })),
  };
  let res: Response;
  try {
    res = await fetch(endpoint, { method: 'POST', headers: { 'x-goog-api-key': key!, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    if (attempt >= cfg.maxRetries) throw e;
    console.log(`  network error, retry ${attempt + 1} in 20s`); await wait(20000);
    return embedBatch(texts, attempt + 1);
  }
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= cfg.maxRetries) throw new Error(`gave up after ${attempt} retries (HTTP ${res.status})`);
    const j: any = await res.json().catch(() => ({}));
    const delay = Number(JSON.stringify(j).match(/retryDelay\W+(\d+)/)?.[1] ?? 45) + 5;
    // A long delay means the DAILY free quota is used up: do not sleep for hours, stop and resume later.
    if (delay > 900) throw new QuotaExhausted(delay);
    console.log(`  HTTP ${res.status}: ${String(j.error?.message ?? '').slice(0, 140)} -> wait ${delay}s (retry ${attempt + 1})`);
    await wait(delay * 1000);
    return embedBatch(texts, attempt + 1);
  }
  const j: any = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(j.error).slice(0, 300)}`);
  return j.embeddings.map((e: any) => e.values as number[]);
}
const normalize = (v: number[]) => { const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)); return v.map((x) => +(x / n).toPrecision(7)); };

// ---- 1) embed ---------------------------------------------------------------------------------
if (todo.length && !dryRun && !applyOnly) {
  const started = Date.now();
  for (let i = 0; i < todo.length; i += cfg.batchSize) {
    const chunk = todo.slice(i, i + cfg.batchSize);
    let vecs: number[][];
    try {
      vecs = await embedBatch(chunk.map(inputText));
    } catch (e) {
      if (!(e instanceof QuotaExhausted)) throw e;
      const at = new Date(Date.now() + e.seconds * 1000);
      console.log(`DAILY FREE QUOTA EXHAUSTED. ${cache.size}/${active.length} vectors are cached (nothing lost).`);
      console.log(`Re-run the same command after ${at.toLocaleString()} (local time); it resumes from the cache.`);
      if (!allowPartial) process.exit(75); // temporary failure: nothing written to the database
      break;
    }
    const rows: CacheRow[] = chunk.map((d, k) => {
      if (vecs[k].length !== cfg.dimensions) throw new Error(`dimension ${vecs[k].length} != ${cfg.dimensions}`);
      return { id: d.source_doc_id, h: inputHash(d), m: cfg.model, v: cfg.version, dim: cfg.dimensions, vec: cfg.normalize ? normalize(vecs[k]) : vecs[k] };
    });
    appendFileSync(cachePath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); // checkpoint after every batch
    rows.forEach((r) => cache.set(r.id, r));
    const done = Math.min(i + cfg.batchSize, todo.length);
    console.log(`embedded ${done}/${todo.length} (${Math.round((Date.now() - started) / 1000)}s)`);
    if (done < todo.length) await wait(cfg.pauseMsBetweenBatches);
  }
} else if (dryRun) console.log('dry run: nothing embedded');

// ---- 2) write to the database --------------------------------------------------------------------
if (embedOnly || dryRun) { console.log(embedOnly ? 'embed-only: not writing to the database' : 'dry run: not writing to the database'); process.exit(0); }
const hasVector = (d: any) => cache.get(d.source_doc_id)?.h === inputHash(d);
const missing = active.filter((d) => !hasVector(d));
if (missing.length && !allowPartial) { console.error(`${missing.length} documents still have no vector; not writing (use --allow-partial to write the rest)`); process.exit(1); }
if (missing.length) console.log(`PARTIAL write: ${active.length - missing.length} vectors now, ${missing.length} documents still without a vector`);

const tag = '$e$';
const sid = `${tag}${sourceId}${tag}`;
const files: { name: string; sql: string }[] = [];
let rows: string[] = []; let size = 0; let part = 0;
const flush = () => {
  if (!rows.length) return;
  const name = `embed_${String(++part).padStart(2, '0')}`;
  files.push({
    name,
    sql: `update public.documents d set embedding = v.vec::extensions.vector, embedding_model = ${tag}${cfg.model}${tag},
  embedding_version = ${tag}${cfg.version}${tag}, embedding_dim = ${cfg.dimensions}, embedding_content_hash = v.h
from (values\n${rows.join(',\n')}\n) as v(sdi, vec, h)
where d.source_id = ${sid} and d.source_doc_id = v.sdi;`,
  });
  rows = []; size = 0;
};
for (const d of active.filter(hasVector)) {
  const c = cache.get(d.source_doc_id)!;
  const row = `(${tag}${d.source_doc_id}${tag}, ${tag}[${c.vec.join(',')}]${tag}, ${tag}${c.h}${tag})`;
  if (size + row.length > 650_000) flush();
  rows.push(row); size += row.length;
}
flush();

const checkpoint: Record<string, string> = existsSync(ckPath) ? JSON.parse(readFileSync(ckPath, 'utf8')) : {};
let applied = 0; let skipped = 0;
for (const f of files) {
  const file = join(sqlDir, `${f.name}.sql`);
  const body = `begin;\n${f.sql}\ncommit;\n`;
  writeFileSync(file, body);
  const h = sha(body);
  if (checkpoint[f.name] === h) { skipped++; console.log(`skip   ${f.name} (already applied)`); continue; }
  console.log(`apply  ${f.name} (${Math.round(body.length / 1024)} KB)`);
  execFileSync('npx', ['supabase', 'db', 'query', '--remote', '--yes', '-f', file], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], shell: true });
  checkpoint[f.name] = h;
  writeFileSync(ckPath, JSON.stringify(checkpoint, null, 2)); // checkpoint after every file
  applied++;
}
console.log(`done: ${applied} files applied, ${skipped} skipped`);
