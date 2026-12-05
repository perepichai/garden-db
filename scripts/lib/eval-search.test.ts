// Run: node --test scripts/lib/eval-search.test.ts (no network, no CLI: a fake runner).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cliRunner, createSearch, explainFailure, searchSql } from './eval-search.ts';

const recorder = (reply: string) => {
  const sql: string[] = [];
  return { sql, run: (s: string) => { sql.push(s); return reply; } };
};
const ok = JSON.stringify({ boundary: 'x', rows: [{ source_doc_id: 'a' }, { source_doc_id: 'b' }] });
const failing = (stderr: string) => () => { throw Object.assign(new Error('Command failed: …'), { stderr }); };

test('calls search_documents with the arguments the gate builds, never options', () => {
  const { sql, run } = recorder(ok);
  assert.deepEqual(createSearch(run, 10).search('  калій   восени ', [0.5, -1e-7]), ['a', 'b']);
  assert.equal(sql[0], "select source_doc_id from public.search_documents(query_text => $e0$калій восени$e0$, query_embedding => '[0.5,-1e-7]'::jsonb, filters => '{}'::jsonb, result_limit => '10'::jsonb)");
  assert.match(searchSql('калій', null, 10), /query_embedding => null,/);
  assert.doesNotMatch(sql[0], /options/);
});

test('the query text cannot leave its quotes, and only numbers go into a vector', () => {
  assert.match(searchSql("x $e0$); drop table t; -- '", null, 10), /query_text => \$e1\$x \$e0\$\); drop table t; -- '\$e1\$,/);
  assert.match(searchSql('x $e0', null, 10), /\$e1\$x \$e0\$e1\$/);
  assert.throws(() => searchSql('x', ["1'"] as any, 10), /not numeric/);
  assert.throws(() => searchSql('   ', null, 10), /not a query/);
  assert.throws(() => cliRunner('.', 'a b.sql'), /unsafe/);
});

test('a CLI that is not linked or not logged in fails loudly and says what to run', () => {
  assert.throws(() => createSearch(failing('Cannot find project ref. Have you run supabase link?'), 10).check(), /not linked.*supabase link/);
  for (const stderr of ['unexpected status 401: {"message":"Invalid access token"}', 'Access token not provided. Supply an access token']) {
    assert.throws(() => createSearch(failing(stderr), 10).check(), /not logged in.*supabase login/);
  }
  assert.equal(explainFailure('npm notice run x\nunexpected status 400: ERROR sbp_abc123'), 'unexpected status 400: ERROR sbp_…');
  assert.throws(() => createSearch(() => 'Confirmation required', 10).check(), /no readable result/);
  assert.throws(() => createSearch(recorder('{"rows":[{"id":1}]}').run, 10).search('x', null), /unexpected shape/);
});
