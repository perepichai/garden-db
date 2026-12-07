// ai_log.attempts on every repo migration in an in-memory Postgres (PGlite): ask_log_add stores reason codes, the
// five-argument call of the function deployed before the migration still works, anything that is not a code is
// rejected, and the table and function stay service role only. Placeholder rows only; no network.
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { fuzzystrmatch } from '@electric-sql/pglite/contrib/fuzzystrmatch';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { aiConfig } from '../functions/_shared/ai.config.ts';
import { FAILURE_REASONS } from '../functions/ask/providers.ts';

const migrations = join(import.meta.dirname, '..', 'migrations');
const db = new PGlite({ extensions: { vector, pg_trgm, fuzzystrmatch, unaccent } });
const rows = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => (await db.query<T>(sql)).rows;
const as = async <T>(role: 'anon' | 'authenticated' | 'service_role', run: () => Promise<T>): Promise<T> => {
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
};
const add = (attempts: string) =>
  as('service_role', () => db.exec(`select public.ask_log_add('q', '{}'::bigint[], 'none', false, false, ${attempts})`));

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create function public.rls_auto_enable() returns event_trigger language plpgsql as $f$ begin end $f$;
    create schema extensions; grant usage on schema extensions, public to anon, authenticated, service_role;
    alter database postgres set search_path = "$user", public, extensions; set search_path = "$user", public, extensions;`);
  for (const f of readdirSync(migrations).sort()) await db.exec(readFileSync(join(migrations, f), 'utf8'));
});

beforeEach(async () => {
  await db.exec('delete from public.ai_log');
});

test('ask_log_add stores the reason codes of failed attempts', async () => {
  await add(`array['gemini:http:503', 'gemini:timeout', 'gemini:invalid', 'groq:rate:413', 'gemini:http']`);
  const [r] = await rows<{ attempts: string[]; provider: string }>('select attempts, provider from public.ai_log');
  assert.deepEqual(r!.attempts, ['gemini:http:503', 'gemini:timeout', 'gemini:invalid', 'groq:rate:413', 'gemini:http']);
});

test('every code the function can emit is accepted: each configured provider × each failure reason, with and without a status', async () => {
  // a code the check rejected would lose the whole row of a counted question, silently (ai_log is a record)
  const codes = aiConfig.ask.models.flatMap((m) => FAILURE_REASONS.flatMap((r) => [`${m.id}:${r}`, `${m.id}:${r}:503`]));
  for (const code of codes) await add(`array['${code}']`);
  assert.equal((await rows('select 1 from public.ai_log')).length, codes.length);
});

test('the five-argument call of the function deployed before the migration still writes a row, with no attempts', async () => {
  await as('service_role', () => db.exec(`select public.ask_log_add(p_question => 'q', p_source_ids => '{1}'::bigint[], p_provider => 'gemini', p_not_found => false, p_name_flag => false)`));
  const [r] = await rows<{ attempts: string[] }>('select attempts from public.ai_log');
  assert.deepEqual(r!.attempts, []);
  await add('null');
  assert.equal((await rows('select 1 from public.ai_log')).length, 2);
});

test('anything that is not a reason code is rejected: text, bodies, unknown providers or reasons, nulls, too many', async () => {
  for (const bad of [
    `array['как вырастить манго']`,
    `array['gemini:http:503 {"error":"overloaded"}']`,
    `array['openai:http:500']`,
    `array['gemini:quota']`,
    `array['gemini:http:5031']`,
    `array['gemini:http:503,gemini:timeout']`, // one element pretending to be two
    `array[null]::text[]`,
    `array_fill('gemini:timeout'::text, array[9])`,
    `array[array['gemini:timeout']]`,
  ]) {
    await assert.rejects(add(bad), /ai_log_attempts_codes/, bad);
  }
  assert.equal((await rows('select 1 from public.ai_log')).length, 0);
});

test('the table and the function stay service role only', async () => {
  for (const role of ['anon', 'authenticated'] as const) {
    await assert.rejects(as(role, () => db.exec('select attempts from public.ai_log')), /permission denied/);
    await assert.rejects(as(role, () => db.exec(`select public.ask_log_add('q', '{}', 'none', false, false, '{}')`)), /permission denied/);
  }
  await assert.rejects(as('service_role', () => db.exec(`insert into public.ai_log (question, provider, not_found) values ('q', 'none', false)`)), /permission denied/);
  const old = await rows(`select 1 from pg_proc where proname = 'ask_log_add' and pronargs = 5`);
  assert.equal(old.length, 0, 'the old signature is gone, so a five-argument call is not ambiguous');
});
