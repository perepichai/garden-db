// Usage: npm run eval:ask -- [--yes] [--only id,id]
// Manual check of AI answers (eval/ask-queries.json) through the DEPLOYED `ask`, as the site calls it (public
// publishable key only). WITHOUT --yes it only lists the questions and sends nothing.
// With --yes every question is counted against today's quota (per user and global) and may call Gemini (free tier).
// Full replies (claims and source summaries) go to data/eval-ask/ (gitignored) for reading; never commit them.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appConfig } from '../web/src/app/core/config.ts';
import { aiConfig } from '../supabase/functions/_shared/ai.config.ts';
import { readQueries, runQueries } from './lib/eval-ask.ts';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const fail = (message: string): never => { console.error(message); process.exit(1); };

let queries = readQueries(JSON.parse(readFileSync(join(root, 'eval', 'ask-queries.json'), 'utf8')));
if (args.includes('--only')) {
  const ids = (args[args.indexOf('--only') + 1] ?? '').split(',').filter(Boolean);
  const unknown = ids.filter((id) => !queries.some((q) => q.id === id));
  if (!ids.length || unknown.length) fail(`--only: unknown or missing id(s) ${unknown.join(', ')}`);
  queries = queries.filter((q) => ids.includes(q.id));
}

if (!args.includes('--yes')) {
  for (const q of queries) console.log(`${q.id.padEnd(20)} ${q.intent.padEnd(10)} ${q.question}`);
  console.log(`\nNothing was sent. With --yes: ${queries.length} real questions (daily limit ${aiConfig.ask.quota.userPerDay} per user, ${aiConfig.ask.quota.globalPerDay} in total).`);
  process.exit(0);
}

const { results, stopped } = await runQueries(
  queries,
  async (question) => {
    const res = await fetch(`${appConfig.supabaseUrl}/functions/v1/ask`, {
      method: 'POST',
      headers: { apikey: appConfig.supabasePublishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(appConfig.askTimeoutMs),
    });
    return { http: res.status, body: await res.json().catch(() => null) };
  },
  (r) => {
    console.log(`${r.failures.length ? 'FAIL' : r.warnings.length ? 'warn' : 'ok  '} ${r.id.padEnd(20)} ${r.status.padEnd(14)} claims ${r.claims}  [${r.views.join(', ')}]  left ${r.remaining ?? '?'}`);
    for (const m of [...r.failures, ...r.warnings]) console.log(`       - ${m}`);
  },
);

const dir = join(root, 'data', 'eval-ask');
mkdirSync(dir, { recursive: true });
const out = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify({ stopped, results }, null, 1) + '\n');

const failed = results.filter((r) => r.failures.length).length;
console.log(`\n${results.length}/${queries.length} asked, ${failed} failed, ${results.filter((r) => r.warnings.length).length} with warnings. Full replies: ${out}`);
if (stopped) console.log(`STOPPED: ${stopped}`);
process.exitCode = failed || stopped ? 1 : 0;
