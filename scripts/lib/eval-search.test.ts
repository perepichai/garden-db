// Run: node --test scripts/lib/eval-search.test.ts (no network, no secrets: fake fetch, invented keys).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { SERVICE_KEY_VAR, checkedUrl, createSearch, serviceKeyFrom } from './eval-search.ts';

const KEY = 'sb_secret_invented';
const URL_ = 'https://example.supabase.co';

const recorder = (reply: () => Response) => {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fake = (async (url: any, init: any) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return reply();
  }) as typeof fetch;
  return { calls, fake };
};
const rows = () => new Response(JSON.stringify([{ source_doc_id: 'a' }, { source_doc_id: 'b' }]), { status: 200 });

test('calls search_documents with the arguments the gate builds, never options', async () => {
  const { calls, fake } = recorder(rows);
  const search = createSearch({ url: URL_, key: KEY, limit: 10, fetch: fake });
  assert.deepEqual(await search('  калій   восени ', [0.5]), ['a', 'b']);
  await search('калій', null);
  assert.equal(calls[0].url, `${URL_}/rest/v1/rpc/search_documents`);
  assert.deepEqual(calls[0].body, { query_text: 'калій восени', query_embedding: [0.5], filters: {}, result_limit: 10 });
  assert.equal(calls[1].body.query_embedding, null);
  assert.equal(calls[0].headers.apikey, KEY);
  assert.equal(calls[0].headers.authorization, undefined);
});

test('a refused or unreachable database fails loudly without the key, the address or the body', async () => {
  const refused = recorder(() => new Response(JSON.stringify({ message: `bad ${KEY}` }), { status: 401 }));
  const down = (async () => { throw new Error(`cannot reach ${URL_} with ${KEY}`); }) as typeof fetch;
  for (const [fake, want] of [[refused.fake, /HTTP 401/], [down, /no answer/]] as const) {
    await assert.rejects(createSearch({ url: URL_, key: KEY, limit: 10, fetch: fake })('калій', [0.123]), (e: Error) => {
      assert.match(e.message, want);
      assert.doesNotMatch(e.message, /sb_secret|supabase\.co|0\.123/);
      return true;
    });
  }
});

const withKey = (value: string) => serviceKeyFrom({ [SERVICE_KEY_VAR]: value });

test('the key must be a secret key, and goes only to a Supabase or local address', () => {
  assert.throws(() => serviceKeyFrom({}), /SUPABASE_SERVICE_ROLE_KEY is missing/);
  assert.throws(() => withKey('sb_publishable_x'), /publishable/);
  assert.throws(() => withKey('sb_secret a'), (e: Error) => !e.message.includes('sb_secret a'));
  assert.equal(withKey(` ${KEY} `), KEY);
  assert.equal(checkedUrl('http://127.0.0.1:54321'), 'http://127.0.0.1:54321');
  for (const bad of ['http://example.supabase.co', 'https://example.com', 'nonsense']) assert.throws(() => checkedUrl(bad), /SUPABASE_URL/);
});

test('npm run eval stops at once when the key is missing', () => {
  const run = spawnSync(process.execPath, [resolve(import.meta.dirname, '..', 'eval.ts')], {
    env: { ...process.env, [SERVICE_KEY_VAR]: '', GEMINI_API_KEY: '' }, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /SUPABASE_SERVICE_ROLE_KEY is missing/);
  assert.equal(run.stdout, '');
});
