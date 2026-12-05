export type AnswerSourceKind = 'ask' | 'off';

// Public, non-secret configuration (the publishable key is designed to be shipped to browsers; RLS + column grants protect the data).
export const appConfig = {
  siteName: 'Garden DB', // placeholder: the neutral site name is the owner's decision (Stage 5)
  supabaseUrl: 'https://njiyvopbfxwjwqzghuxy.supabase.co',
  supabasePublishableKey: 'sb_publishable_axzRAUfBsh5yYeOmEjLiMw_yIQxiq4C',
  requestTimeoutMs: 8000,
  // The transport behind «Запитати»: 'ask' = the Edge Function; 'off' = no AI request is made and every question ends
  // as «не вдалося отримати відповідь» with the search results. The development build answers from fixtures whatever
  // this says (`ng serve -c live` talks to the real function and spends its quota).
  answerSource: 'ask' as AnswerSourceKind,
  // `ask` runs retrieval and a model call, so it gets its own limit. It must stay well ABOVE the server's own deadline
  // (ai.config.ts → ask.deadlineMs + ask.logTimeoutMs): a client that gives up first loses a counted question.
  askTimeoutMs: 40_000,
  pageSize: 20,
  maxPageSize: 50,
  // Contact for takedown/corrections. Empty until the owner provides one (never a public GitHub issue).
  takedownContact: '',
  exampleQueries: [
    'калій',
    'чим обробити від вишневої мухи',
    'заморозки під час цвітіння',
    'запилювач для Фолфера',
    'кербовка коли',
    'розтріскування Lapins',
    'схема посадки UFO',
  ],
} as const;
