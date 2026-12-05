// Usage: node scripts/prepare.ts <source_id>
// Pipeline step 1: adapter -> prepared/*.jsonl + quality report. Does NOT touch the database.
// Output stays under data/<source_id>/prepared/ (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sourceId = process.argv[2];
if (!sourceId || !/^[a-z0-9][a-z0-9_-]*$/.test(sourceId)) {
  console.error('Usage: node scripts/prepare.ts <source_id>');
  process.exit(1);
}
const root = resolve(import.meta.dirname, '..');
const dataRoot = join(root, 'data');
const dataDir = join(dataRoot, sourceId);

const config = (await import(pathToFileURL(join(root, 'sources', `${sourceId}.config.ts`)).href)).default;
const adapter = await import(pathToFileURL(join(root, 'scripts', 'import', `${config.adapter}.ts`)).href);

// Owner-confirmed entries from extra vocab files are applied on top of the shared seed.
// Applied = owner-confirmed, plus groups that are PURE spelling variants of one name (auto-confirmed).
// Groups joining different names stay "proposed" until the owner confirms them.
const { isPureSpellingGroup } = await import(pathToFileURL(join(root, 'scripts', 'lib', 'common.ts')).href);
const extraSynonyms: unknown[] = [];
const applied: { owner: string[]; auto_spelling: string[] } = { owner: [], auto_spelling: [] };
for (const f of (config.vocabFiles ?? []) as string[]) {
  const mod = await import(pathToFileURL(join(root, f)).href);
  for (const pr of mod.proposals as { confirmed?: boolean; type: string; note?: string; canonical: string; variants: string[]; crop?: string }[]) {
    if (!['variety', 'rootstock', 'product', 'term'].includes(pr.type)) continue;
    const auto = !pr.confirmed && isPureSpellingGroup(pr);
    if (pr.confirmed || auto) {
      extraSynonyms.push({ entity_type: pr.type, canonical: pr.canonical, variants: pr.variants, crop: pr.crop });
      (auto ? applied.auto_spelling : applied.owner).push(pr.canonical);
    }
  }
}
const otherHashes = adapter.loadOtherHashes(dataRoot, sourceId);
const result = adapter.prepare(config, dataDir, otherHashes, extraSynonyms);

const out = join(dataDir, 'prepared');
mkdirSync(out, { recursive: true });
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
writeFileSync(join(out, 'source.json'), JSON.stringify(result.source, null, 2));
writeFileSync(join(out, 'videos.jsonl'), jsonl(result.videos));
writeFileSync(join(out, 'documents.jsonl'), jsonl(result.docs));
writeFileSync(join(out, 'disputes.json'), JSON.stringify(result.disputes, null, 2));
writeFileSync(join(out, 'quality-report.json'), JSON.stringify(result.report, null, 2));
// LOCAL ONLY (gitignored data/): opening "Name Surname"-like phrases not tied to the asker's handle, for manual review
writeFileSync(join(out, 'names-review.csv'), '﻿' + ['reply_no,opening_phrase', ...(result.namesReview ?? []).map((n: { no: string; phrase: string }) => `${n.no},"${n.phrase.replace(/"/g, '""')}"`)].join('\n') + '\n');
writeFileSync(join(out, 'synonyms-applied.json'), JSON.stringify(applied, null, 2));
// LOCAL ONLY: what the personal-data rules could not decide (the owner reviews only these)
const qq = (s: string) => '"' + String(s).replace(/"/g, '""') + '"';
const keptByTok = new Map<string, { n: number; ex: any }>();
for (const k of (result.piiKeptOpeners ?? []) as any[]) { const key = k.token.toLowerCase(); const e = keptByTok.get(key) ?? { n: 0, ex: k }; e.n++; keptByTok.set(key, e); }
writeFileSync(join(out, 'pii-openers-kept.csv'), '\ufeff' + ['token,occurrences,example_record,example_field,example_context  (OPTIONAL audit: rare words that open a sentence, kept as ordinary words)',
  ...[...keptByTok].sort((a, b) => b[1].n - a[1].n).map(([t, e]) => [qq(t), e.n, e.ex.record, e.ex.field, qq(e.ex.context)].join(','))].join('\n') + '\n');
// LOCAL ONLY: name findings a protected phrase suppressed or trimmed, one row per (record, token), for the owner's audit
const shielded = new Map<string, any>(((result.piiShielded ?? []) as any[]).map((r) => [r.record + '|' + r.token, r]));
writeFileSync(join(out, 'pii-shielded.csv'), '\ufeff' + ['record,field,kind,token,context,reason',
  ...[...shielded.values()].map((r) => [r.record, r.field, r.kind, qq(r.token), qq(r.context), qq(r.reason)].join(','))].join('\n') + '\n');
// LOCAL ONLY: every name token removed or listed in the owner's rules (used to prove none is in a commit or a public field)
writeFileSync(join(out, 'pii-oracle-tokens.txt'), [...new Set((result.piiOracle ?? []) as string[])].sort().join('\n') + '\n');
writeFileSync(join(out, 'pii-redacted-tokens.txt'), [...new Set((result.piiTokens ?? []) as string[])].filter((t) => t.length >= 3).sort().join('\n') + '\n');
writeFileSync(join(out, 'pii-leftovers.csv'), '\ufeff' + ['n,record,field,kind,token,context,reason',
  ...(result.piiLeftovers ?? []).map((r: any, i: number) => [i + 1, r.record, r.field, r.kind, qq(r.token), qq(r.context), qq(r.reason)].join(','))].join('\n') + '\n');
// Dictionary for the database: shared seed + this source's applied groups, merged by (type, canonical, crop).
const { synonymsSeed } = await import(pathToFileURL(join(root, 'sources', 'vocab', 'synonyms.seed.ts')).href);
const merged = new Map<string, { entity_type: string; canonical: string; crop: string | null; variants: Set<string> }>();
for (const s of [...synonymsSeed, ...extraSynonyms] as { entity_type: string; canonical: string; crop?: string; variants: string[] }[]) {
  const k = `${s.entity_type}|${s.canonical}`; // same name + type = same group; keep the crop if either side has one
  const g = merged.get(k) ?? { entity_type: s.entity_type, canonical: s.canonical, crop: s.crop ?? null, variants: new Set<string>() };
  g.crop = g.crop ?? s.crop ?? null;
  [s.canonical, ...s.variants].forEach((v) => g.variants.add(v.toLowerCase().trim()));
  merged.set(k, g);
}
writeFileSync(join(out, 'synonyms.json'), JSON.stringify([...merged.values()].map((g) => ({ ...g, variants: [...g.variants] })), null, 1));
console.log(`synonyms for the database: ${merged.size} groups`);
console.log(`synonym groups applied: ${applied.owner.length} owner-confirmed + ${applied.auto_spelling.length} auto (pure spelling)`);
console.log(`prepared ${result.docs.length} documents, ${result.videos.length} videos, ${result.disputes.length} disputes -> ${out}`);
console.log(JSON.stringify(result.report, null, 2));
