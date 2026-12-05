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

const run = (rows: Record<string, string>[], rules: object, notNames: object[] = [], ownerList?: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'pii-test-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'videos.csv'), csv(headers(config.columns.videos), [{ '№': '1', 'Видео': 'Видео', 'Ссылка': 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }]));
  writeFileSync(join(dir, 'transcripts.csv'), csv(headers(config.columns.transcripts), []));
  writeFileSync(join(dir, 'answers.csv'), csv(headers(config.columns.answers), rows));
  writeFileSync(join(dir, 'dispute-review.json'), '{"disputes":{}}');
  writeFileSync(join(dir, 'keyfacts-corrections.json'), '{"corrections":[]}');
  writeFileSync(join(dir, 'pii-rules.json'), JSON.stringify({ publicTokens: [], privateNames: [], ...rules }));
  if (ownerList) writeFileSync(join(dir, 'pii-oracle.txt'), ownerList);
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

// Digit groups that are NOT phones: dates, S-allele strings, variety designations, price / size ranges.
const NOT_PHONES = [
  'Это сорт ( S3 - S 12 ) 10.06. -18. 06. Дальше.',
  'Он созревает 2 -7 .06. , а SMS -150 - 14 -21.06. , по погоде.',
  'Другой - 10- 15.07. , Final - 140 - 15 - 20.08. поздний.',
  'Встреча 14-15 . 02 2030 г. Приходите.',
  'Цена 25 000 - 30 000 грн, или 100000-150000, или 150 000 - 200 000 грн.',
  'Бюджет 250 000-300 000 и 12 500 - 15 000.',
  'Калибр 26 - 28 - 30 - 32 - 34 мм.',
  'Цена 1 050 000 - 1 200 000 грн.',
  'Даты 12.05.24 - 20.05.24 были.',
];
// made-up numbers in the usual spellings -> what must be left of the text around them
const PHONES: [string, RegExp][] = [
  ['Звоните 0000000000 после обеда.', /0000000000/],
  ['Телефон 067 000 00 00.', /000 00/],
  ['Телефон (067) 000-00-00.', /000-00/],
  ['Телефон +38 067 000 00 00.', /000 00/],
  ['Телефон 38067 000 00 00.', /000 00/],
  ['Телефон 8-900-000-00-00.', /000-00/],
  ['Телефон +995 500 00 00 00.', /00 00/],
  ['Телефон 67 000 00 00.', /000 00/],
  ['Звоните 12.05 067 000 00 00.', /000 00/],
  ['Моб - 067 - 000 - 00 - 00.', /000 - 00/],
  ['SMS - 0670000000.', /0000000/],
  ['SMS - 8 900 000 00 00.', /000 00/],
  ['Квартира 5 067 000-00-00.', /000-00/],
  ['Heart - 67 000 00 00.', /000 00/],
  ['Лапинс - 912 000 00 00.', /000 00/],
  ['Звоните 12.05 67 000 00 00.', /000 00/],
  ['Номер 67 000.12.05.', /000\.12/],
  ['Номер 7-912-000-12.05.', /912-000/],
  ['Номер 8 (495) 000-12.05.', /000-12/],
  ['Номер 0 67 000 12.05.', /000 12/],
  ['Номер 93 123-4567.', /123-4567/],
  ['Номер 67 000-1111.', /000-1111/],
  ['Номер 50 123 - 45 678.', /45 678/],
  ['Номер 912-933-944.', /933-944/],
  ['Было 12.05.2024 067 000 00 00.', /000 00/],
  ['Было 12.05 - 20.05 067 000 00 00.', /000 00/],
  ['Было 12.05.24 050 000 00 00.', /000 00/],
];

test('dates, S-alleles, variety designations and price or size ranges are not phones', () => {
  const r = run([...NOT_PHONES.map((text, i) => answer(String(9600 + i), text)), ...PHONES.map(([text], i) => answer(String(9700 + i), text))], {});
  const text = (no: number) => r.docs.find((d) => d.legacy_no === String(no))!.text_clean;
  NOT_PHONES.forEach((s, i) => assert.doesNotMatch(text(9600 + i), /\[контакти/, s));
  NOT_PHONES.forEach((s, i) => assert.equal(text(9600 + i).replace(/\s+/g, ''), s.replace(/\s+/g, ''), s));
  PHONES.forEach(([s, gone], i) => { assert.match(text(9700 + i), /\[контакти/, s); assert.doesNotMatch(text(9700 + i), gone, s); });
});

test('a date in front of a phone number stays', () => {
  const r = run([answer('9790', 'Звоните с 12.05 067 000 00 00 утром.')], {});
  assert.match(r.docs[0].text_clean, /с 12\.05 \[контакти\] утром/);
});

test('a private name does not apply in the records its notIn lists, and nowhere else', () => {
  const rules = (notIn: string[]) => ({ privateNames: [{ stem: 'тестсек', onlyAddress: true, notIn }] });
  const rows = [
    answer('9801', 'Тестсек', '', 'Секатор — (Тестсек).'),
    answer('9802', 'Лучше секаторы Тестсек, а пилы другие.'),
    answer('9803', 'Тестсек, поливайте.'),
    answer('9804', 'Это говорил Тестсек вчера.'),
  ];
  const r = run(rows, rules(['c9801', 'c9802']));
  const doc = (no: string) => r.docs.find((d) => d.legacy_no === no)!;
  assert.equal(doc('9801').text_clean, 'Тестсек');
  assert.equal(doc('9801').key_facts, 'Секатор — (Тестсек).');
  assert.equal(doc('9802').text_clean, 'Лучше секаторы Тестсек, а пилы другие.');
  assert.doesNotMatch(doc('9803').text_clean, /Тестсек/);
  assert.doesNotMatch(doc('9804').text_clean, /Тестсек/); // removed elsewhere = removed everywhere not listed
  assert.equal(r.report.pii.oracle.occurrences_still_present, 0);
  // the owner's own list is never excused: the kept brand is then reported
  assert.ok(run(rows.slice(0, 2), rules(['c9801', 'c9802']), [], 'тестсек').report.pii.oracle.occurrences_still_present > 0);
  assert.throws(() => run(rows, rules(['c9999'])), /record not found/);
  assert.throws(() => run([...rows, answer('9805', 'Поливайте.')], rules(['c9805'])), /not in this record/);
  assert.throws(() => run([answer('9806', 'Это пишет Зорг Тестсек из сада. Потом пришел тот Тестсек с грушами.')], rules(['c9806'])), /also removed as part of a name/);
});
