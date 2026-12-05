// Usage: node scripts/disputes-publish.ts <source_id> [--apply]
// Publishes the disputes the owner approved (prepared/disputes.json → approved). Run only AFTER the import of the same
// prepared files and only with the owner's OK. Without --apply it only writes the SQL (data/<id>/prepared/sql/).
// In the same transaction the database is first compared with the review (versions, status, line, caption, topic
// expressions, links): any difference aborts the whole run and is listed. A dispute without a visible, citable linked
// record stays a draft. Prints the state afterwards (read-only query).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { publishSql } from './lib/disputes-sql.ts';
import type { PreparedDispute } from './lib/disputes.ts';

const sourceId = process.argv[2];
if (!sourceId) { console.error('Usage: node scripts/disputes-publish.ts <source_id> [--apply]'); process.exit(1); }
const root = resolve(import.meta.dirname, '..');
const prepared = join(root, 'data', sourceId, 'prepared');
const disputes: PreparedDispute[] = JSON.parse(readFileSync(join(prepared, 'disputes.json'), 'utf8'));
const approved = disputes.filter((d) => d.approved);
if (!approved.length) { console.log('nothing approved'); process.exit(0); }

let n = 0;
let tag = '$g0$';
while (JSON.stringify(disputes).includes(tag)) tag = `$g${++n}$`;
const str = (v: unknown): string => (v == null ? 'null' : `${tag}${String(v)}${tag}`);
const arr = (a: string[]): string => (a.length ? `array[${a.map(str).join(',')}]::text[]` : `'{}'::text[]`);
const json = (v: unknown): string => `${str(JSON.stringify(v))}::jsonb`;
const sql = publishSql(sourceId, disputes, { str, arr, json });

const sqlDir = join(prepared, 'sql');
mkdirSync(sqlDir, { recursive: true });
const file = join(sqlDir, '07_disputes_publish.sql');
writeFileSync(file, `begin;\n${sql}\ncommit;\n`);
console.log(`${approved.length} approved; SQL: ${file}`);
if (!process.argv.includes('--apply')) { console.log('dry run (add --apply to publish)'); process.exit(0); }

const run = (args: string[]): string =>
  execFileSync('npx', ['supabase', 'db', 'query', '--remote', ...args], { cwd: root, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
try {
  run(['--yes', '-f', file]);
} catch {
  console.error('NOT PUBLISHED (see the database message above). If the database differs from the review: run the import of these');
  console.error('prepared files again (remove "05_disputes" from prepared/import-checkpoint.json so it is not skipped), then retry.');
  process.exit(1);
}
const check = join(sqlDir, '_state.sql');
writeFileSync(check, "select publication_status, status, count(*) from public.disputes group by 1, 2 order by 1, 2");
console.log(run(['--read-only', '-f', check]));
