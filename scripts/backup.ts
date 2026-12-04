// Usage: node scripts/backup.ts [--keep 8]
// Zero-cost logical backup of the REMOTE database (the Supabase Free plan has no backups, and `supabase db dump`
// needs a local pg_dump that is not installed here). Exports every table to JSONL through the linked Supabase CLI
// (read-only queries, no DB password), into the gitignored data/backups/<timestamp>/ with a manifest of row counts
// and SHA-256 checksums. Vectors (`embedding`) and the generated `fts` column are skipped: they are rebuilt from
// the embeddings cache / by the database. Old backups beyond --keep are deleted.
//
// This is a safety net for data that CANNOT be re-derived from raw files (owner flags such as is_hidden / notes /
// permission_status, settings, summaries, ai_log...). Everything else is rebuilt: see README "Rebuild from scratch".
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const keepArg = process.argv.indexOf('--keep');
const keep = keepArg > 0 ? Number(process.argv[keepArg + 1]) : 8;

// Add new public tables here when a migration creates them (summaries, ai_log, rate_limits, ...).
const TABLES = ['sources', 'crops', 'categories', 'synonyms', 'videos', 'documents', 'disputes', 'dispute_documents', 'settings', 'ai_log'];
const SKIP_COLUMNS = ['embedding', 'fts'];

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupsDir = join(root, 'data', 'backups');
const dir = join(backupsDir, stamp);
mkdirSync(dir, { recursive: true });

function query(sql: string): any[] {
  const f = join(dir, '_query.sql');
  writeFileSync(f, sql);
  const out = execFileSync('npx', ['supabase', 'db', 'query', '--remote', '--read-only', '-o', 'json', '-f', f], {
    cwd: root, shell: true, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const start = out.indexOf('{');
  const parsed = JSON.parse(out.slice(start));
  return parsed.rows as any[];
}

// a backup is taken BEFORE a migration is applied, so a table the migration creates may not exist yet
const existing = new Set(query(`select tablename from pg_catalog.pg_tables where schemaname = 'public'`).map((x) => x.tablename));
for (const t of TABLES.filter((x) => !existing.has(x))) console.log(`${t.padEnd(18)} not in the database yet`);

const manifest: Record<string, { rows: number; sha256: string }> = {};
for (const t of TABLES.filter((x) => existing.has(x))) {
  const minus = SKIP_COLUMNS.map((c) => ` - '${c}'`).join('');
  const rows = query(`select to_jsonb(t)${minus} as r from public.${t} t order by 1`).map((x) => x.r);
  const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  writeFileSync(join(dir, `${t}.jsonl`), body);
  manifest[t] = { rows: rows.length, sha256: createHash('sha256').update(body).digest('hex') };
  console.log(`${t.padEnd(18)} ${String(rows.length).padStart(6)} rows`);
}
rmSync(join(dir, '_query.sql'), { force: true });
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ created_at: new Date().toISOString(), skipped_columns: SKIP_COLUMNS, tables: manifest }, null, 2));

// rotation
if (existsSync(backupsDir)) {
  const all = readdirSync(backupsDir).filter((d) => /^\d{4}-\d{2}-\d{2}T/.test(d)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(backupsDir, old), { recursive: true, force: true });
}
console.log(`backup written to ${dir}`);
