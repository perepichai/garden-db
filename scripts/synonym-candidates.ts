// Usage: node scripts/synonym-candidates.ts <source_id>
// Writes two review files into data/<source_id>/prepared/ (gitignored):
//   synonym-candidates.csv : everything (confirmed, auto-confirmed spelling groups, proposed, unreviewed)
//   synonym-review.csv     : ONLY groups that join DIFFERENT names and are not yet confirmed, with one
//                            example context each (owner reviews these; nothing here is applied)
// A group is auto-confirmed only when it is a pure spelling variant of one name (see isPureSpellingGroup).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPureSpellingGroup, spellingKey } from './lib/common.ts';

const sourceId = process.argv[2];
if (!sourceId) { console.error('Usage: node scripts/synonym-candidates.ts <source_id>'); process.exit(1); }
const root = resolve(import.meta.dirname, '..');
const prepared = join(root, 'data', sourceId, 'prepared');
const report = JSON.parse(readFileSync(join(prepared, 'quality-report.json'), 'utf8'));
const docs = readFileSync(join(prepared, 'documents.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const mod = await import(pathToFileURL(join(root, 'sources', 'vocab', `${sourceId}.proposals.ts`)).href);

type Prop = { canonical: string; type: string; crop?: string; confirmed?: boolean; variants: string[]; note?: string };
type Row = {
  canonical: string; type: string; crop: string; variants: Set<string>; count: number;
  status: string; confirmed: string; note: string;
};
const proposals = mod.proposals as Prop[];

const byVariant = new Map<string, number>();
proposals.forEach((p, i) => p.variants.forEach((v) => byVariant.set(v.toLowerCase(), i)));

const informational = (p: Prop) => p.type === 'crop' || p.type === 'attribute'; // never imported as entities
const statusOf = (p: Prop | null) =>
  !p ? 'unreviewed'
    : informational(p) ? 'informational'
    : p.confirmed ? 'confirmed'
    : isPureSpellingGroup(p) ? 'auto-spelling'
    : 'proposed';
const rowFrom = (p: Prop | null, token: string): Row => ({
  canonical: p?.canonical ?? token, type: p?.type ?? '', crop: p?.crop ?? '', variants: new Set<string>(), count: 0,
  status: statusOf(p),
  confirmed: p?.confirmed ? 'yes (owner)' : statusOf(p) === 'auto-spelling' ? 'auto (spelling)' : '',
  note: p?.note ?? '',
});

const groups = new Map<string, Row>();
for (const [token, n] of report.synonym_candidates.top as [string, number][]) {
  const pi = byVariant.get(token);
  const key = pi != null ? `p${pi}` : `n:${spellingKey(token)}`;
  const g = groups.get(key) ?? rowFrom(pi != null ? proposals[pi] : null, token);
  g.variants.add(token);
  g.count += n;
  groups.set(key, g);
}
proposals.forEach((p, i) => {
  if (groups.has(`p${i}`)) return;
  const g = rowFrom(p, p.canonical);
  p.variants.forEach((v) => g.variants.add(v));
  groups.set(`p${i}`, g);
});

const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
const rows = [...groups.values()].sort((a, b) => b.count - a.count || a.canonical.localeCompare(b.canonical));
const bom = '﻿';

// ---- full file
const header = 'canonical,type,crop,variants,count_in_top300,status,confirmed,note';
writeFileSync(
  join(prepared, 'synonym-candidates.csv'),
  bom + [header, ...rows.map((g) => [q(g.canonical), g.type, g.crop, q([...g.variants].join(' | ')), g.count, g.status, g.confirmed, q(g.note)].join(','))].join('\n') + '\n',
);

// ---- review file: proposed groups only, with document counts and one example context each
const example = (variants: string[]): string => {
  for (const v of variants) {
    const re = new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
    for (const d of docs) {
      const src = d.key_facts as string | null; // the source's own summary line, not a commenter's question
      const m = src && re.exec(src);
      if (m) return '…' + src.slice(Math.max(0, m.index - 45), m.index + v.length + 45).replace(/\s+/g, ' ') + '…';
    }
  }
  return '';
};
const docCount = (variants: string[]) => {
  const set = new Set(variants.map((v) => v.toLowerCase()));
  return docs.filter((d) => (d.terms as string[]).some((t) => set.has(t.toLowerCase()))).length;
};
const review = rows.filter((r) => r.status === 'proposed');
writeFileSync(
  join(prepared, 'synonym-review.csv'),
  bom + ['canonical,type,crop,variants,docs_with_token,example_context,note',
    ...review.map((g) => {
      const vs = [...g.variants];
      return [q(g.canonical), g.type, g.crop, q(vs.join(' | ')), docCount(vs), q(example(vs)), q(g.note)].join(',');
    })].join('\n') + '\n',
);

const by = (s: string) => rows.filter((r) => r.status === s);
console.log(`groups: ${rows.length} | owner-confirmed: ${by('confirmed').length} | auto (pure spelling): ${by('auto-spelling').length} | proposed (need review): ${by('proposed').length} | unreviewed tokens: ${by('unreviewed').length}`);
console.log('auto-confirmed:', by('auto-spelling').map((r) => r.canonical).join(', '));
