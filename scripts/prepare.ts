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
writeFileSync(join(out, 'synonyms-applied.json'), JSON.stringify(applied, null, 2));
console.log(`synonym groups applied: ${applied.owner.length} owner-confirmed + ${applied.auto_spelling.length} auto (pure spelling)`);
console.log(`prepared ${result.docs.length} documents, ${result.videos.length} videos, ${result.disputes.length} disputes -> ${out}`);
console.log(JSON.stringify(result.report, null, 2));
