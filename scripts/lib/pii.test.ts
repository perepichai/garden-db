// The name rules versus vocabulary: through the real import adapter, on made-up records in a temporary data folder.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import config from '../../sources/matsenko-youtube.config.ts';
import { prepare } from '../import/youtube-csv.ts';
import { buildProtector } from './protect.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const headers = (m: Record<string, string | null>) => Object.keys(m).map((h) => h.replace(/^prefix:(.*)$/, '$1 (x)'));
const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
const csv = (h: string[], rows: Record<string, string>[]) =>
  [h.map(cell).join(','), ...rows.map((r) => h.map((k) => cell(r[k] ?? '')).join(','))].join('\n') + '\n';

const video = '[Видео](https://www.youtube.com/watch?v=aaaaaaaaaaa)';
const answer = (no: string, text: string, asker = '', keyFacts = '') => ({
  '№': no, 'Видео': video, 'Ссылка на ответ': `[o](https://www.youtube.com/watch?v=aaaaaaaaaaa&lc=c${no})`,
  'Дата ответа (≈)': '≈01.2024', 'Категория': 'Прочее', 'Вопрос': 'Какой сорт посадить в этом году?',
  'Ответ': text, 'Автор вопроса': asker, 'Ключевые факты': keyFacts,
});

const run = (rows: Record<string, string>[], rules: object, notNames: object[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), 'pii-test-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'videos.csv'), csv(headers(config.columns.videos), [{ '№': '1', 'Видео': 'Видео', 'Ссылка': 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }]));
  writeFileSync(join(dir, 'transcripts.csv'), csv(headers(config.columns.transcripts), []));
  writeFileSync(join(dir, 'answers.csv'), csv(headers(config.columns.answers), rows));
  writeFileSync(join(dir, 'dispute-review.json'), '{"disputes":{}}');
  writeFileSync(join(dir, 'keyfacts-corrections.json'), '{"corrections":[]}');
  writeFileSync(join(dir, 'pii-rules.json'), JSON.stringify({ publicTokens: [], privateNames: [], ...rules }));
  return prepare({ ...config, pii: { ...config.pii, notNames } } as unknown as typeof config, dir, new Set());
};

// Variety names, kept. Number -> [answer text, asker handle]
const KEPT: Record<string, string> = {
  '9001': 'Сорта такие: Royal Tioga, Gala и Лэйт Лори. У Лэйт Лори поздний срок.',
  '9002': 'Ранние сорта: Фаралия, Фарбели, Приция.',
  '9003': 'Не знаю такого сорта, как Керазин!',
  '9004': 'Это фирма Provedo, Испания.',
  '9005': 'Так считает Квентин Профессорский, а сорт Санбурст ранний.',
  '9006': 'Об этом писал Выдуманнов ещё давно.',
};
// A person who happens to be spelled like a variety: [answer text, what must be gone, asker handle]
const GONE: [string, string, RegExp, string?][] = [
  ['9101', 'Линда, добрый день! Да, Линда, всё верно.', /Линда/, '@ЛиндаВымышленко'],
  ['9102', 'Скала, здравствуйте! Вам, Скала, отвечу так.', /Скала/, '@ЗоргСкала'],
  ['9103', 'Как писал выше наш Шалах про полив.', /Шалах/, '@ЗоргШалах'],
  ['9104', 'Галя, спасибо за вопрос. Это так.', /Галя/],
  ['9105', 'Всё верно, Стелла! Поливайте.', /Стелла/],
  ['9106', 'Спасибо, Дроган!', /Дроган/],
  ['9107', 'Это видно в саду, где работает Линда Вымышленко.', /Линда|Вымышленко/],
  ['9108', 'Это видно в саду, где работает Зорг Скала.', /Зорг|Скала/],
  ['9109', 'Это видно у Гала Вымышленко и у Галины Вымышленной в саду.', /Гала|Вымышлен|Галин/],
  ['9110', 'Так делает Скала И.П. у себя.', /Скала|И\.П\./],
  ['9111', 'Да. Юстина. Поливайте.', /Юстина/],
  ['9112', 'Бампер_1985, поливайте.', /Бампер/],
  ['9113', 'zorg stella! Поливайте чаще.', /zorg|stella/],
  ['9114', 'Это видно в саду, где работает Стелла Секретова.', /Стелла|Секретова/],
  ['9115', 'Юстина, спасибо за вопрос. Пишите на test@example.com.', /Юстина|example\.com/],
  ['9116', 'Привезли Gala Секретнов и Санбурст.', /Секретнов/, '@GalaSekretnov'],
  ['9117', 'Вы правы, Скала, поливайте.', /Скала/],
  ['9118', 'Вы правы, Скала.', /Скала/],
  ['9119', 'Вы правы — Шалах.', /Шалах/],
  ['9120', 'Вы про этот сорт, Скала?', /Скала/],
  ['9121', 'Добрый день Скала поливайте.', /Скала/],
  ['9122', 'Спасибо, дорогой Дроган, за вопрос.', /Дроган/],
  ['9123', 'Это сад, где работает Линда Скала.', /Линда|Скала/],
  ['9124', 'Линда Скала! Поливайте.', /Линда|Скала/],
  ['9125', 'Это сад, где работает Зорг Дроган.', /Зорг|Дроган/],
];

const result = run(
  [
    ...Object.entries(KEPT).map(([no, text]) => answer(no, text, '', no === '9001' ? 'Royal Tioga, Gala, Лэйт Лори.' : '')),
    ...GONE.map(([no, text, , asker]) => answer(no, text, asker)),
    answer('9130', 'Привезли саженцы, их взял Дроган вчера.'),
  ],
  { publicPersons: ['Квентин Профессорский'], publicSurnames: ['Выдуманнов'], privateNames: [{ stem: 'секретнов' }], privatePairs: ['стелла секретова'] },
);
const doc = (no: string) => result.docs.find((d) => d.legacy_no === no)!;

test('vocabulary names, listed names and public persons are kept', () => {
  for (const [no, text] of Object.entries(KEPT)) assert.equal(doc(no).text_clean, text, no);
  assert.equal(doc('9001').key_facts, 'Royal Tioga, Gala, Лэйт Лори.');
});

test('a person spelled like a variety is still removed', () => {
  for (const [no, , gone] of GONE) assert.doesNotMatch(doc(no).text_clean, gone, no);
  assert.match(doc('9116').text_clean, /Санбурст/);
  assert.equal(result.report.pii.oracle.occurrences_still_present, 0);
});

test('what a protected phrase suppressed is listed for the owner', () => {
  assert.ok(result.piiShielded.some((s) => s.record === 'a9002'));
  // a surname removed elsewhere, left standing here because it is also spelled like a variety
  assert.ok(result.piiShielded.some((s) => s.record === 'a9130' && s.kind === 'propagated_global'));
});

test('a word audited as a non-name is kept in that record only, and never shelters anything else', () => {
  const entry = (no: string, ...words: string[]) => ({ id: `c${no}`, words });
  const r = run(
    [
      answer('9401', 'Учтите! Поливайте.'),
      answer('9402', 'Учтите! Поливайте.'),
      answer('9403', 'Приходил Учтите Вымышленко в сад.'),
      answer('9404', 'Секретнов! Поливайте.'),
      answer('9405', 'Это сад, где работает Зорг Тестландия.'),
      answer('9406', 'Дальше идёт Тестландия и горы.'),
    ],
    { privateNames: [{ stem: 'секретнов' }] },
    [entry('9401', 'Учтите'), entry('9403', 'Учтите'), entry('9404', 'Секретнов'), entry('9406', 'Тестландия'), entry('9999', 'Учтите')],
  );
  const text = (no: string) => r.docs.find((d) => d.legacy_no === no)!.text_clean;
  assert.equal(text('9401'), 'Учтите! Поливайте.');
  assert.doesNotMatch(text('9402'), /Учтите/);
  assert.doesNotMatch(text('9403'), /Вымышленко/);
  assert.doesNotMatch(text('9404'), /Секретнов/);
  assert.doesNotMatch(text('9405'), /Зорг|Тестландия/);
  assert.equal(text('9406'), 'Дальше идёт Тестландия и горы.');
  assert.equal(r.report.pii.oracle.occurrences_still_present, 0);
  assert.deepEqual(r.report.pii.audited_non_names_stale, ['c9999: record not found', 'a9403: учтите']);
  assert.deepEqual(r.report.pii.audited_non_names_conflicts, ['a9404: секретнов (private name)', 'a9403: учтите (also part of a removed name)']);
});

test('an audit never keeps a private pair, a name removed in the same record, a nickname or initials with a surname', () => {
  const entry = (no: string) => ({ id: `c${no}`, words: ['Тестландия'] });
  const r = run(
    [
      answer('9501', 'Это сад, где работает Зорг Выдумщина.'),
      answer('9502', 'Выдумщина, поливайте.'),
      answer('9503', 'Это сад, где работает Зорг Тестландия. Тестландия, поливайте.'),
      answer('9504', 'Тестландия_1985, поливайте.'),
      answer('9505', 'Это регион. Так делает И.П. Тестландия у себя.'),
    ],
    { privatePairs: ['зорг выдумщина'] },
    [{ id: 'c9502', words: ['Выдумщина'] }, entry('9503'), entry('9504'), entry('9505')],
  );
  for (const no of ['9502', '9503', '9504', '9505']) assert.doesNotMatch(r.docs.find((d) => d.legacy_no === no)!.text_clean, /Выдумщина|Тестландия/, no);
  assert.ok(r.report.pii.audited_non_names_conflicts.includes('a9502: выдумщина (private name)'));
  assert.equal(r.report.pii.oracle.occurrences_still_present, 0);
});

test('a one-word entry in publicPersons stops the run', () => {
  assert.throws(() => run([answer('9201', 'Поливайте.')], { publicPersons: ['Выдуманнов'] }), /publicSurnames/);
});

test('matching is by whole words with case endings only', () => {
  const ranges = buildProtector(['Гала', 'Санбурст', 'Royal Tioga', 'Фриц Цан', 'И. Выдуманнов']);
  const hit = (s: string) => ranges(s).map(([a, b]) => s.slice(a, b));
  assert.deepEqual(hit('Санбурста, Санбурстом'), ['Санбурста', 'Санбурстом']);
  assert.deepEqual(hit('Гала Галя Галу Галина Санбурстов'), ['Гала']); // a 3-letter stem takes no endings on its own
  assert.deepEqual(hit('у Фрица Цана'), ['Фрица Цана']);
  assert.deepEqual(hit('royal tioga; Royal. Tioga; Royal, Tioga; Royal Tiogas; И.Выдуманнов'), ['royal tioga', 'И.Выдуманнов']);
});
