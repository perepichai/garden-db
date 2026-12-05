// Owner corrections of single cells: through the real import adapter, on made-up records in a temporary data folder.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import config from '../../sources/matsenko-youtube.config.ts';
import { prepare } from '../import/youtube-csv.ts';
import { sha256 } from './common.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const headers = (m: Record<string, string | null>) => Object.keys(m).map((h) => h.replace(/^prefix:(.*)$/, '$1 (x)'));
const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
const csv = (h: string[], rows: Record<string, string>[]) =>
  [h.map(cell).join(','), ...rows.map((r) => h.map((k) => cell(r[k] ?? '')).join(','))].join('\n') + '\n';
const video = '[Видео](https://www.youtube.com/watch?v=aaaaaaaaaaa)';
const textHeader = headers(config.columns.transcripts).find((h) => h.startsWith('Текст фрагмента'))!;

const OLD = { keyFacts: 'Поливать раз в неделю (вероятно, летом).', text: 'Это сорт Выдумка, вероятно Догадка.', tags: 'Саммит; Лапинс' };
const row = {
  answer: { '№': '1', 'Видео': video, 'Ссылка на ответ': '[o](https://www.youtube.com/watch?v=aaaaaaaaaaa&lc=c1)', 'Дата ответа (≈)': '≈01.2024', 'Категория': 'Прочее', 'Вопрос': 'Как часто поливать молодой сад?', 'Ответ': 'Раз в неделю.', 'Ключевые факты': OLD.keyFacts },
  transcript: { '№': '1', '№ видео': '1', 'Видео': video, 'Начало': '00:10', 'Конец': '00:50', 'Ссылка на момент': '[0:10](https://www.youtube.com/watch?v=aaaaaaaaaaa&t=10s)', 'Культура': 'черешня', 'Категория': 'Прочее', [textHeader]: OLD.text, 'Ключевые факты': 'Сорт Выдумка.', 'Сорта/подвои/термины': OLD.tags },
};

const run = (corrections: object[] | null, extra: { videos?: Record<string, string>[]; transcripts?: Record<string, string>[] } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'corrections-test-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'videos.csv'), csv(headers(config.columns.videos), [{ '№': '1', 'Видео': 'Видео', 'Ссылка': 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }, ...(extra.videos ?? [])]));
  writeFileSync(join(dir, 'answers.csv'), csv(headers(config.columns.answers), [row.answer]));
  writeFileSync(join(dir, 'transcripts.csv'), csv(headers(config.columns.transcripts), [row.transcript, ...(extra.transcripts ?? [])]));
  writeFileSync(join(dir, 'dispute-review.json'), '{"disputes":{}}');
  if (corrections) writeFileSync(join(dir, 'keyfacts-corrections.json'), JSON.stringify({ corrections }));
  return prepare(config, dir, new Set());
};
const fix = (type: string, field: string, old: string, next: string, no = '1') => ({ type, no, field, old_sha256: sha256(old), new: next });

test('a correction replaces the summary line, the text and the sheet tags', () => {
  const plain = run([]);
  const result = run([
    fix('answer', 'key_facts', OLD.keyFacts, 'Поливать раз в неделю.'),
    fix('transcript', 'fragment_text', OLD.text, 'Это сорт Выдумка.'),
    fix('transcript', 'entities', OLD.tags, 'Саммит'),
  ]);
  const of = (r: typeof result, type: string) => r.docs.find((d) => d.doc_type === type)!;
  assert.equal(of(result, 'answer').key_facts, 'Поливать раз в неделю.');
  assert.equal(of(result, 'transcript').text_clean, 'Это сорт Выдумка.');
  assert.equal(of(plain, 'transcript').varieties.length, 2);
  assert.equal(of(result, 'transcript').varieties.length, 1);
  assert.notEqual(of(result, 'transcript').content_hash, of(plain, 'transcript').content_hash);
  assert.equal(of(result, 'transcript').source_doc_id, of(plain, 'transcript').source_doc_id);
});

test('a missing file, a changed old line, an unknown record or field and a duplicate stop the run', () => {
  const good = fix('answer', 'key_facts', OLD.keyFacts, 'Новая строка.');
  assert.throws(() => run(null), /missing/);
  assert.throws(() => run([fix('answer', 'key_facts', 'другая строка', 'Новая.')]), /old text changed/);
  assert.throws(() => run([fix('answer', 'key_facts', OLD.keyFacts, 'Новая.', '99')]), /record not found/);
  assert.throws(() => run([fix('answer', 'no_such', OLD.keyFacts, 'Новая.')]), /not a correctable content field/);
  assert.throws(() => run([good, good]), /duplicate/);
  assert.throws(() => run([fix('note', 'key_facts', OLD.keyFacts, 'Новая.')]), /unknown type/);
  assert.throws(() => run([{ ...good, new: ' ' }]), /non-blank/);
  for (const field of ['no', 'moment_url', 'video', 'start']) {
    assert.throws(() => run([fix('transcript', field, 'x', 'y')]), /not a correctable content field/);
  }
});

test('a shortened fragment stays the kept version among near-duplicates', () => {
  const extra = {
    videos: [{ '№': '2', 'Видео': 'Видео', 'Ссылка': 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }],
    transcripts: [{ ...row.transcript, '№': '2', '№ видео': '2', [textHeader]: 'Это сорт Выдумка.' }],
  };
  const hidden = (r: ReturnType<typeof run>) => r.docs.filter((d) => d.is_hidden).map((d) => d.legacy_no);
  assert.deepEqual(hidden(run([], extra)), ['2']);
  assert.deepEqual(hidden(run([fix('transcript', 'fragment_text', OLD.text, 'Сорт.')], extra)), ['2']);
});

test('the quality report lists summary lines that cite record numbers until they are corrected', () => {
  const cited = (r: ReturnType<typeof run>) => (r.report as any).context.summaries_citing_record_numbers;
  assert.deepEqual(cited(run([fix('answer', 'key_facts', OLD.keyFacts, 'Поливать, см. №12.')])), ['answer №1']);
  assert.deepEqual(cited(run([])), []);
});

test('a corrected text still goes through the name rules', () => {
  const result = run([fix('answer', 'key_facts', OLD.keyFacts, 'Писать на test@example.com.')]);
  assert.doesNotMatch(result.docs.find((d) => d.doc_type === 'answer')!.key_facts!, /example\.com/);
});
