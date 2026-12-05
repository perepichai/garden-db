// Source #1 config: public YouTube videos and comments of the Matsenko nursery channel.
// Mappings and attribution only: no raw data here, safe to commit.
// Adding another source = another file like this one + an adapter name. No app code changes.

import { notNames } from './vocab/matsenko-youtube.not-names.ts';
import { protectedNames } from './vocab/matsenko-youtube.protected.ts';

export default {
  id: 'matsenko-youtube',
  adapter: 'youtube-csv',

  // --- row for the `sources` table (attribution_text is a DRAFT for owner review) ---
  source: {
    name: 'Питомник Маценко (YouTube-канал @sagentcicom)',
    type: 'youtube_channel',
    url: 'https://www.youtube.com/@sagentcicom',
    language: ['ru', 'uk'],
    crops: ['sweet_cherry', 'peach', 'apricot', 'plum', 'pear', 'apple'],
    attribution_text:
      'Матеріали публічного YouTube-каналу розсадника Маценка (https://www.youtube.com/@sagentcicom, сайт sagentci.com): відео та відповіді автора на коментарі; зібрано 17.11.2026. Неофіційна добірка: проєкт не пов’язаний із розсадником і не схвалений ним. Права на оригінали належать авторам.',
    permission_status: 'unknown',
    collected_at: '2026-11-17',
  },

  files: {
    answers: 'answers.csv',
    transcripts: 'transcripts.csv',
    videos: 'videos.csv',
    handbook: 'handbook.md',
    disputeReview: 'dispute-review.json', // the owner's decisions on the contradictions (private, in data/)
    corrections: 'keyfacts-corrections.json', // the owner's corrections of single cells (private, in data/); required
  },

  defaults: { crop: 'sweet_cherry', language: 'ru', fts_config: 'russian' },

  // Column mapping: exact source header -> English field.
  // `prefix:` headers are matched by prefix (the transcript text header is long).
  // `null` = known column that must NOT be imported (personal data).
  columns: {
    answers: {
      '№': 'no',
      'Категория': 'category',
      'Вопрос': 'question',
      'Ответ': 'answer',
      'Автор ответа': 'answer_author',
      'Ключевые факты': 'key_facts',
      'Доп. категории': 'extra_categories',
      'Сорта, подвои, термины': 'entities',
      'Уточнения в ветке': 'clarifications',
      'Контекст ветки': 'thread_context',
      'Автор вопроса': null, // question_author: never imported
      'Видео': 'video',
      'Ссылка на ответ': 'answer_url',
      'Дата ответа (≈)': 'date',
    },
    transcripts: {
      '№': 'no',
      '№ видео': 'video_no',
      'Видео': 'video',
      'Начало': 'start',
      'Конец': 'end',
      'Ссылка на момент': 'moment_url',
      'Культура': 'culture',
      'Категория': 'category',
      'Доп. категории': 'extra_categories',
      'Кто говорит (≈)': 'speaker',
      'prefix:Текст фрагмента': 'fragment_text',
      'Ключевые факты': 'key_facts',
      'Сорта/подвои/термины': 'entities',
      'Примечания': 'notes',
    },
    videos: {
      '№': 'no',
      'Видео': 'title',
      'Ссылка': 'url',
      'Дата публикации': 'published_at',
      'Источник': 'origin',
      'Комментариев всего': 'comments_total',
      'Ответов авторов': 'author_replies',
      'Статус': 'status',
      'Расшифровка': 'transcript_status',
      'Дата обработки': 'processed_at',
      'Транскрипт': 'transcript_summary',
    },
  },

  // Source category names -> generic category slugs.
  categoryMap: {
    'Формировка и обрезка': 'pruning_training',
    'Прочее': 'other',
    'Питомник: заказ и доставка': 'nursery_orders',
    'Сорта и их качества': 'varieties',
    'Опыление и S-аллели': 'pollination',
    'Защита и препараты': 'protection',
    'Подвои': 'rootstocks',
    'Посадка и закладка сада': 'planting',
    'Климат и заморозки': 'climate_frost',
    'Урожай и сбыт': 'harvest_sales',
    'Полив': 'irrigation',
    'Подкормка и удобрения': 'fertilizing',
    'Подпитка и удобрения': 'fertilizing', // known defect: variant spelling, mapped to fertilizing
    'Кербовка': 'pruning_training', // notching is part of "Формировка и обрезка" in the handbook
    'Регуляторы роста': 'protection', // lookup ignores a trailing parenthetical note
    'Ранняя плодоносность на ВСЛ-2': 'rootstocks',
    'Шпалера и опоры': 'trellis',
    'Уход и почва': 'care_soil',
  },

  // Values in categories that carry no information (ignored, never mapped to 'other').
  ignoreCategoryValues: ['—', '-', '–'],

  // Crop detection (regex sources, case-insensitive, unicode). Used on the culture cell of
  // transcripts and on question + answer + entities of replies. 'вишн' excludes the pest
  // phrase «вишневая/вишнёвая муха». Default crop applies only when nothing is detected.
  cropPatterns: {
    // Stem-based (Russian/Ukrainian inflect), anchored at the start of a word.
    sweet_cherry: '(?<![\\p{L}])черешн',
    // noun forms only: the adjective stem вишнев-/вишнёв- (colour, pest, ...) is not a crop mention
    sour_cherry: '(?<![\\p{L}])(вишн(?!ев|ёв)|вишен)',
    peach: '(?<![\\p{L}])персик',
    apricot: '(?<![\\p{L}])абрикос',
    plum: '(?<![\\p{L}])(слив(?!к)|алыч|аличі)',
    pear: '(?<![\\p{L}])груш',
    apple: '(?<![\\p{L}])(яблон|яблок|яблун|яблук)',
  },
  // Phrases removed from the text BEFORE crop detection (they name a pest or a rootstock, not a crop).
  // Owner-approved list (rows #103, #484, #486, #625 were false positives of the loose patterns):
  cropTextExclusions: [
    'вишн[её]в\\p{L}*\\s+мух\\p{L}*', // «вишнёвая/вишневая муха»: pest
    'вишнев\\p{L}*\\s+мух\\p{L}*', // Ukrainian «вишнева муха»
    'магалеб\\p{L}*(\\s+вишн\\p{L}*)?', // «магалебская вишня», «магалебка»: rootstock
    'вишн\\p{L}*\\s+(как|в\\s+качестве)\\s+подво\\p{L}*', // «вишня как подвой»: rootstock
    'подво[йяю]\\p{L}*\\s+алыч\\p{L}*', // «подвой алыча»: alycha as a rootstock, not the crop
    '(?<![\\p{L}])на\\s+алыч\\p{L}*', // «на алыче» (grafted on alycha): same meaning, found in #103 (extension of the approved list)
    'слив\\p{L}*\\s+оспы', // «сливовой оспы» (plum pox): a disease name
    'слив\\p{L}*\\s+гибрид\\p{L}*', // «сливовых гибридов»: rootstock hybrids
  ],
  // Extra synonym/proposal files; only entries with confirmed: true are applied.
  vocabFiles: ['sources/vocab/matsenko-youtube.proposals.ts'],
  // A culture value meaning "not crop-specific" with no explicit crop list -> crops: ['general'].
  generalCropWords: ['общее', 'разные'],
  generalCropSlug: 'general',

  // Replies that are only a clock value (e.g. "07:32:00" = 7:32) become a link to that video moment.
  // Short replies (< maxAnswerChars) with an empty/vague question (< minQuestionChars) are low_info:
  // searchable, but excluded from AI context.
  lowInfo: { maxAnswerChars: 20, minQuestionChars: 25 },

  // Author's own business phone in replies: kept in text_original, replaced in everything public/AI-facing.
  // Only these records are redacted; other phone-like numbers are just FLAGGED in the report.
  phoneRedaction: {
    answerNos: ['4', '436'],
    placeholder: '[контакти розсадника — sagentci.com]',
    pattern: '(?<!\\d)\\+?\\d{10,12}(?!\\d)',
  },

  // Question text starting with a dash = the author's own comment, not a reply to a viewer.
  authorCommentQuestionPattern: '^\\s*[—–]',

  cleaning: {
    // service notes left by the spreadsheet author (regex source strings)
    removePatterns: ['\\s*\\(не в плейлисте\\?\\)'],
  },
  anonymize: {
    ownHandles: ['@aleksandr_matsenko', '@sagentcicom'], // channel authors: public, kept
    mentionReplacement: '[користувач]',
    // Openings that look like "Name Surname" but are NOT a person (restore after auditing names-review.csv):
    // Owner audit of names-review.csv: these two are NOT persons (a slogan, a garden's name).
    keepOpenings: ['Героям Слава', 'Александровский Сад'] as string[],
    // EXPLICIT rule, not a silent exception: records where the author names sellers / suppliers publicly as recommendations.
    // Names stay as written there; e-mails, phones, profile links and @handles are still redacted. (Owner decision.)
    recommendedSellers: [
      { type: 'answer', no: '739', why: 'cuttings sellers the author recommends by name' },
      { type: 'answer', no: '362', why: 'where to buy Промалин: suppliers the author names' },
    ] as { type: string; no: string; why: string }[],
    // Record-specific redactions and owner corrections (patterns only: real names must never be written into this committed file).
    // Applied to question / text_original / text_clean / key_facts / context of the matching record.
    redactions: [
      { type: 'answer', no: '153', why: 'sign-off with a name', pattern: "(с уважением[,\\s]+(?:[\\p{Ll}ё]+\\s+){0,3})\\p{Lu}[\\p{L}'’-]+", replacement: '$1[користувач]' },
      { type: 'answer', no: '121', why: '«уважаемый <имя>»', pattern: "(уважаем(?:ый|ая))\\s+\\p{Lu}[\\p{L}'’-]+", replacement: '$1' },
      { type: 'transcript', no: '222', why: '«коллега <имя>» in the editor notes', pattern: "(коллега)\\s+\\p{Lu}[\\p{L}'’-]+", replacement: '$1' },
      { type: 'answer', no: '280', why: 'owner: the summary line keeps only what the answer says', pattern: 'не продаётся питомником;\\s*|\\s*\\(UPOV\\)', replacement: '' },
      { type: 'answer', no: '640', why: 'owner: editorial inference in the summary line, not said in the answer', pattern: '\\s*\\(т\\.е\\. сроки цветения[^)]*\\)', replacement: '' },
      { type: 'answer', no: '598', why: 'owner: name-like phrase in the summary line', pattern: 'Королева\\s+\\p{Lu}\\p{Ll}+', replacement: '[назва]' },
    ] as { type: string; no: string; why: string; pattern: string; replacement: string }[],
  },

  // Speaker values -> ROLES (an array; never a name or a region). Owner decision, Phase A1. Ordered PATTERNS, first match
  // wins; they deliberately contain no personal names or places (the committed config must not carry them).
  // roles: author | nursery_channel | nursery_staff | garden_owner | guest | other | unknown
  speakerRoles: [
    { pattern: '^@aleksandr_matsenko$', roles: ['author'] },
    { pattern: '^@sagentcicom$', roles: ['nursery_channel'] },
    { pattern: '^Автор \\(сын', roles: ['nursery_staff'] },                       // the author's relative who works at the nursery
    { pattern: '^Автор; собеседник', roles: ['author', 'guest'] },
    { pattern: '^Автор; ведущий', roles: ['author', 'nursery_staff'] },
    { pattern: '^Автор / другие', roles: ['author', 'other'] },
    { pattern: '^Автор.*(хозяин сада)|^Хозяин сада / автор', roles: ['author', 'garden_owner'] },
    { pattern: '^Хозяин сада$', roles: ['garden_owner'] },
    { pattern: '^Клиент питомника', roles: ['guest'] },
    { pattern: '^Ведущий питомник', roles: ['nursery_staff'] },
    { pattern: '^(Автор|Маценко)', roles: ['author'] },
  ] as { pattern: string; roles: string[] }[],

  // Personal-data pass (scripts/lib/pii.ts). The owner's lists of public experts / private names live in the LOCAL file
  // data/<source_id>/pii-rules.json (real names are never written into this committed file).
  pii: { contactPlaceholder: '[контакти]', protectedNames, notNames },

  // Tags derived from the TEXT (exact whole-token match through applied synonym groups; no fuzzy), stored apart
  // from the sheet's own tags so they can be recomputed or dropped. Variants shorter than minLetters are ignored;
  // `exclude` lists canonical names that are ordinary words or given names.
  derivedTags: { minLetters: 4, exclude: ['Alex', 'Rocket', 'Крупноплодная'] as string[] }, // ordinary words / given names

  // Video numbers from this one on are Shorts (also detected from `origin`).
  shortsFromNo: 110,
} as const;
