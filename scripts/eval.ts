// Usage: node --env-file=.env scripts/eval.ts [--label <name>] [--save] [--cache-only] [--compare <baseline.json>]
// Search-quality eval on a FIXED graded set (eval/queries.json: query text + source_doc_id + grade only).
//   grade 2 = directly answers the query, grade 1 = related / partial (graded from summary lines, independent of ranking).
// Runs every query through the RPC search_documents with the service role (SUPABASE_SERVICE_ROLE_KEY in .env) and the
// same arguments the `search` gate builds, not through the gate (no gate quota, no rate limit), twice:
//   "vectors" = with the query embedding (production behaviour), "text" = FTS + trigram only (quota-exhausted fallback).
// Query vectors are cached locally (data/<source>/prepared/query-vectors-cache.json, gitignored), so a re-run spends NO
// Gemini quota. Only query texts missing from the cache are embedded (1 request each); --cache-only forbids that.
// Metrics per query: nDCG@5 (gain 2^grade-1), relevant-in-top-3, relevant-in-top-5 (counts of graded records), MRR
// (first graded record). Totals are macro averages; "excl. small" leaves out queries with fewer than 3 graded records.
// --save writes eval/baseline-<date>.json (ranked source_doc_ids + metrics, still ids only).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { aiConfig } from '../supabase/functions/_shared/ai.config.ts';
import { normalizeQuery, normalizeVector } from '../supabase/functions/_shared/gate.ts';
import { createSearch, serviceKeyFrom } from './lib/eval-search.ts';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (n: string): boolean => args.includes(n);
const opt = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const cacheOnly = flag('--cache-only');
const save = flag('--save');
const compareWith = opt('--compare');
const label = opt('--label') ?? 'current-ranking';

const SUPABASE_URL = process.env.SUPABASE_URL ?? 'https://njiyvopbfxwjwqzghuxy.supabase.co'; // public; override for another project
const CACHE = join(root, 'data', process.env.EVAL_SOURCE ?? 'matsenko-youtube', 'prepared', 'query-vectors-cache.json');
const cfg = aiConfig.embedding;
const TOP = 10; // fetch 10, score the top 5

interface EvalQuery { q: string; group: string; relevant: Record<string, number>; small?: boolean }
const set: { version: number; queries: EvalQuery[] } = JSON.parse(readFileSync(join(root, 'eval', 'queries.json'), 'utf8'));

const fail = (message: string): never => { console.error(message); process.exit(1); };

// --- database access (checked first: nothing is spent when it is not configured) ---
let search: ReturnType<typeof createSearch>;
try {
  search = createSearch({ url: SUPABASE_URL, key: serviceKeyFrom(process.env), limit: TOP, fetch });
} catch (e) {
  search = fail((e as Error).message);
}

// --- query vectors (cache first; Gemini only for texts that are not cached) ---
const cache: Record<string, number[]> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
const missing = [...new Set(set.queries.map((x) => x.q))].filter((q) => !cache[q]);
let embedded = 0;
if (missing.length) {
  if (cacheOnly) fail(`--cache-only: ${missing.length} query vectors are not cached: ${missing.join(' | ')}`);
  const key = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!/^[\x21-\x7e]+$/.test(key)) fail('GEMINI_API_KEY is missing or malformed (needed only to embed uncached eval queries)');
  console.log(`embedding ${missing.length} uncached query texts (1 Gemini batch request)`);
  // only the status is reported: never the key, the request or the provider's message about it
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:batchEmbedContents`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ requests: missing.map((t) => ({ model: `models/${cfg.model}`, content: { parts: [{ text: normalizeQuery(t).display }] }, taskType: cfg.queryTask, outputDimensionality: cfg.dimensions })) }),
  }).catch(() => fail('Gemini: no answer (network)'));
  const j = (await r.json().catch(() => null)) as { embeddings?: { values: unknown }[] } | null;
  if (!r.ok || j?.embeddings?.length !== missing.length) fail(`Gemini: HTTP ${r.status}, no usable embeddings`);
  missing.forEach((q, i) => {
    const v = normalizeVector(j!.embeddings![i].values, cfg.dimensions); // 768-dim output is not pre-normalized
    cache[q] = v ?? fail(`Gemini: unusable vector for ${q}`);
  });
  mkdirSync(join(CACHE, '..'), { recursive: true });
  writeFileSync(CACHE, JSON.stringify(cache));
  embedded = missing.length;
}
console.log(`query vectors: ${set.queries.length - missing.length}/${set.queries.length} from the local cache, ${embedded} embedded now (Gemini query embeddings spent: ${embedded})`);

// --- metrics ---
const gain = (g: number): number => 2 ** g - 1;
interface Metrics { ndcg5: number; rel3: number; rel5: number; mrr: number }
const score = (ranked: string[], rel: Record<string, number>): Metrics => {
  const top5 = ranked.slice(0, 5);
  const dcg = top5.reduce((s, id, i) => s + gain(rel[id] ?? 0) / Math.log2(i + 2), 0);
  const ideal = Object.values(rel).sort((a, b) => b - a).slice(0, 5);
  const idcg = ideal.reduce((s, g, i) => s + gain(g) / Math.log2(i + 2), 0);
  const first = ranked.findIndex((id) => (rel[id] ?? 0) > 0);
  return {
    ndcg5: idcg ? dcg / idcg : 0,
    rel3: ranked.slice(0, 3).filter((id) => (rel[id] ?? 0) > 0).length,
    rel5: top5.filter((id) => (rel[id] ?? 0) > 0).length,
    mrr: first < 0 || first >= TOP ? 0 : 1 / (first + 1),
  };
};
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const avg = (ms: Metrics[]): Metrics => ({ ndcg5: mean(ms.map((m) => m.ndcg5)), rel3: mean(ms.map((m) => m.rel3)), rel5: mean(ms.map((m) => m.rel5)), mrr: mean(ms.map((m) => m.mrr)) });
const r2 = (n: number): number => Math.round(n * 1000) / 1000;
const round = (m: Metrics): Metrics => ({ ndcg5: r2(m.ndcg5), rel3: r2(m.rel3), rel5: r2(m.rel5), mrr: r2(m.mrr) });

type Mode = 'vectors' | 'text';
const results: Record<Mode, { q: string; group: string; small: boolean; graded: number; top5: string[]; m: Metrics }[]> = { vectors: [], text: [] };
for (const x of set.queries) {
  for (const mode of ['vectors', 'text'] as Mode[]) {
    const ranked = await search(x.q, mode === 'vectors' ? cache[x.q] : null);
    results[mode].push({ q: x.q, group: x.group, small: !!x.small, graded: Object.keys(x.relevant).length, top5: ranked.slice(0, 5), m: score(ranked, x.relevant) });
  }
}

const summarize = (rows: (typeof results)['vectors']) => {
  const by = (f: (r: (typeof rows)[number]) => boolean) => round(avg(rows.filter(f).map((r) => r.m)));
  return {
    total: by(() => true),
    total_excl_small: by((r) => !r.small),
    stage6: by((r) => r.group === 'stage6'),
    typo: by((r) => r.group === 'typo'),
    mixed: by((r) => r.group === 'mixed'),
  };
};
const summary = { vectors: summarize(results.vectors), text: summarize(results.text) };

// --- report ---
const pad = (s: string | number, n: number): string => String(s).padEnd(n);
const f = (n: number): string => n.toFixed(2);
const prev = compareWith ? (JSON.parse(readFileSync(resolve(compareWith), 'utf8')) as { results: Record<Mode, { q: string; m: Metrics }[]> }) : null;
for (const mode of ['vectors', 'text'] as Mode[]) {
  console.log(`\n=== ${mode === 'vectors' ? 'WITH query vectors (production)' : 'TEXT ONLY (FTS + trigram fallback)'} [${label}]`);
  console.log(`${pad('query', 34)}${pad('grp', 7)}${pad('n', 3)}${pad('nDCG@5', 8)}${pad('rel@3', 6)}${pad('rel@5', 6)}${pad('MRR', 6)}${prev ? 'ΔnDCG' : ''}`);
  for (const r of results[mode]) {
    const p = prev?.results[mode].find((x) => x.q === r.q);
    const d = p ? (r.m.ndcg5 - p.m.ndcg5).toFixed(2) : '';
    console.log(`${pad(r.q + (r.small ? ' *' : ''), 34)}${pad(r.group, 7)}${pad(r.graded, 3)}${pad(f(r.m.ndcg5), 8)}${pad(r.m.rel3, 6)}${pad(r.m.rel5, 6)}${pad(f(r.m.mrr), 6)}${d}`);
  }
  const s = summary[mode];
  for (const [k, v] of Object.entries(s)) console.log(`${pad('MEAN ' + k, 41)}${pad(f(v.ndcg5), 8)}${pad(f(v.rel3), 6)}${pad(f(v.rel5), 6)}${f(v.mrr)}`);
}
console.log('\n* = small set (fewer than 3 graded records)');

if (save) {
  const date = new Date().toISOString().slice(0, 10);
  const out = join(root, 'eval', `baseline-${date}.json`);
  const slim = (rows: (typeof results)['vectors']) => rows.map((r) => ({ q: r.q, group: r.group, small: r.small, graded: r.graded, top5: r.top5, m: round(r.m) }));
  writeFileSync(out, JSON.stringify({ version: 1, date, label, metrics: 'nDCG@5 (gain 2^grade-1), rel3/rel5 = graded records in top 3/5, MRR of first graded record', summary, results: { vectors: slim(results.vectors), text: slim(results.text) } }, null, 1) + '\n');
  console.log(`saved ${out}`);
}
