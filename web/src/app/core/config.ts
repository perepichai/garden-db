// Public, non-secret configuration (the publishable key is designed to be shipped to browsers; RLS + column grants protect the data).
export const appConfig = {
  siteName: 'Garden DB', // placeholder: the neutral site name is the owner's decision (Stage 5)
  supabaseUrl: 'https://njiyvopbfxwjwqzghuxy.supabase.co',
  supabasePublishableKey: 'sb_publishable_axzRAUfBsh5yYeOmEjLiMw_yIQxiq4C',
  requestTimeoutMs: 8000,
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
