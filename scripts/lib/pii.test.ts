// The name rules versus vocabulary: through the real import adapter, on made-up records in a temporary data folder.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import config from '../../sources/matsenko-youtube.config.ts';
import { prepare } from '../import/youtube-csv.ts';
import { buildProtector } from './protect.ts';

const dir = mkdtempSync(join(tmpdir(), 'pii-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const headers = (m: Record<string, string | null>) => Object.keys(m).map((h) => h.replace(/^prefix:(.*)$/, '$1 (x)'));
const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
const csv = (h: string[], rows: Record<string, string>[]) =>
  [h.map(cell).join(','), ...rows.map((r) => h.map((k) => cell(r[k] ?? '')).join(','))].join('\n') + '\n';

const video = '[Видео](https://www.youtube.com/watch?v=aaaaaaaaaaa)';
const answer = (no: string, over: Record<string, string>) => ({
  '№': no, 'Видео': video, 'Ссылка на ответ': `[o](https://www.youtube.com/watch?v=aaaaaaaaaaa&lc=c${no})`,
  'Дата ответа (≈)': '≈01.2024', 'Категория': 'Прочее', 'Вопрос': 'Какой сорт посадить в этом году?', ...over,
});

writeFileSync(join(dir, 'videos.csv'), csv(headers(config.columns.videos), [{ '№': '1', 'Видео': 'Видео', 'Ссылка': 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }]));
writeFileSync(join(dir, 'transcripts.csv'), csv(headers(config.columns.transcripts), []));
writeFileSync(join(dir, 'answers.csv'), csv(headers(config.columns.answers), [
  answer('9001', { 'Ответ': 'Сорта такие: Royal Tioga, Gala и Лэйт Лори. У Лэйт Лори поздний срок.', 'Ключевые факты': 'Royal Tioga, Gala, Лэйт Лори.' }),
  answer('9002', { 'Ответ': 'Это видно у Гала Вымышленко и у Галины Вымышленной в саду.' }),
  answer('9003', { 'Ответ': 'Юстина, спасибо за вопрос. Пишите на test@example.com.' }),
  answer('9004', { 'Ответ': 'Так считает Квентин Профессорский, а сорт Санбурст ранний.' }),
  answer('9005', { 'Ответ': 'Привезли Gala Секретнов и Санбурст.', 'Автор вопроса': '@GalaSekretnov' }),
]));
writeFileSync(join(dir, 'dispute-review.json'), '{"disputes":{}}');
writeFileSync(join(dir, 'pii-rules.json'), JSON.stringify({ publicTokens: [], publicPersons: ['Квентин Профессорский'], privateNames: [{ stem: 'секретнов' }] }));

const docs = prepare(config, dir, new Set()).docs;
const doc = (no: string) => docs.find((d) => d.legacy_no === no)!;

test('vocabulary and listed variety names are never replaced, in any text field', () => {
  const d = doc('9001');
  assert.equal(d.text_clean, 'Сорта такие: Royal Tioga, Gala и Лэйт Лори. У Лэйт Лори поздний срок.');
  assert.equal(d.key_facts, 'Royal Tioga, Gala, Лэйт Лори.');
});

test('a name next to a variety name is still removed, and a longer name is not mistaken for the variety', () => {
  const t = doc('9002').text_clean;
  assert.doesNotMatch(t, /Вымышлен|Галин/);
  assert.match(t, /Гала \[користувач\]/);
});

test('a given name used as a form of address stays removed even if a variety is spelled the same; contacts too', () => {
  assert.doesNotMatch(doc('9003').text_clean, /Юстина|example\.com/);
});

test('public persons listed by full name are kept', () => {
  assert.match(doc('9004').text_clean, /Квентин Профессорский/);
  assert.match(doc('9004').text_clean, /Санбурст/);
});

test("the asker's name and the owner's private names go, the variety stays", () => {
  const t = doc('9005').text_clean;
  assert.doesNotMatch(t, /Секретнов/);
  assert.match(t, /Gala/);
  assert.match(t, /Санбурст/);
});

test('matching is by whole words with case endings only', () => {
  const ranges = buildProtector(['Гала', 'Royal Tioga']);
  const hit = (s: string) => ranges(s).map(([a, b]) => s.slice(a, b));
  assert.deepEqual(hit('Гала, Галу, Галой'), ['Гала', 'Галу', 'Галой']);
  assert.deepEqual(hit('Галина Галанов Галаxy'), []);
  assert.deepEqual(hit('royal tioga; Royal. Tioga; Royal, Tioga; Royal Tiogas'), ['royal tioga', 'Royal. Tioga']);
});
