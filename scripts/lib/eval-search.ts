// How the search eval reaches the database: `search_documents` through the linked Supabase CLI, like imports and backups
// (no key or database password on this machine). The arguments are built here the way the `search` gate builds them
// (never `options`); going around the gate spends none of its quotas and meets no rate limit.
// The CLI runs it as a database admin, not read-only (its read-only role may not execute the function): the only
// statements this file can produce are the two SELECTs below.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { queryText } from '../../supabase/functions/_shared/gate.ts';

/** Runs one SQL statement and returns the CLI's JSON output; throws with the CLI's own message in `stderr`. */
export type RunSql = (sql: string) => string;

/** `file` is relative to `root` and goes through a shell: no spaces or shell characters. */
export const cliRunner = (root: string, file: string): RunSql => {
  if (!/^[\w./-]+$/.test(file)) throw new Error(`unsafe SQL file path: ${file}`);
  return (sql) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, sql);
    try {
      return execFileSync('npx', ['supabase', 'db', 'query', '--remote', '--yes', '-o', 'json', '-f', file], {
        cwd: root, shell: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } finally {
      rmSync(path, { force: true });
    }
  };
};

/** A message for the person running the eval. Never the SQL, never anything that looks like a token. */
export const explainFailure = (stderr: string): string => {
  if (/cannot find project ref/i.test(stderr)) return 'the Supabase CLI is not linked to a project: run `npx supabase link --project-ref <ref>`';
  if (/access token not provided|invalid access token|unexpected status 401/i.test(stderr)) return 'the Supabase CLI is not logged in (or the login expired): run `npx supabase login`';
  const line = stderr.split(/\r?\n/).find((l) => /unexpected status|error/i.test(l) && !l.startsWith('npm '));
  return line ? line.replace(/sbp_\w+/g, 'sbp_…').slice(0, 200) : 'no message from the CLI (is it installed? run `npm ci`)';
};

const rowsOf = (run: RunSql, sql: string): any[] => {
  let out: string;
  try {
    out = run(sql);
  } catch (e) {
    throw new Error(`supabase db query failed: ${explainFailure(String((e as { stderr?: unknown }).stderr ?? ''))}`);
  }
  let rows: unknown;
  try {
    rows = JSON.parse(out.slice(out.indexOf('{'))).rows;
  } catch {
    rows = undefined;
  }
  if (!Array.isArray(rows)) throw new Error('supabase db query returned no readable result');
  return rows;
};

/** A dollar-quoted literal whose tag cannot occur in the text. */
const literal = (text: string): string => {
  let n = 0;
  while (`${text}$`.includes(`$e${n}$`)) n++;
  return `$e${n}$${text}$e${n}$`;
};

export const searchSql = (q: string, vec: number[] | null, limit: number): string => {
  const text = queryText(q);
  if (text === null) throw new Error(`${q}: not a query the search gate would accept`);
  if (vec && !vec.every((x) => Number.isFinite(x))) throw new Error(`${q}: the cached query vector is not numeric`);
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`bad result limit: ${limit}`);
  return `select source_doc_id from public.search_documents(query_text => ${literal(text)}, query_embedding => ${vec ? `'${JSON.stringify(vec)}'::jsonb` : 'null'}, filters => '{}'::jsonb, result_limit => '${limit}'::jsonb)`;
};

export const createSearch = (run: RunSql, limit: number) => ({
  /** Fails before anything is spent when the CLI cannot reach the database. */
  check: (): void => {
    rowsOf(run, 'select 1 as ok');
  },
  search: (q: string, vec: number[] | null): string[] => {
    const rows = rowsOf(run, searchSql(q, vec, limit));
    if (rows.some((r) => typeof r?.source_doc_id !== 'string')) throw new Error(`${q}: search_documents returned an unexpected shape`);
    return rows.map((r) => r.source_doc_id as string);
  },
});
