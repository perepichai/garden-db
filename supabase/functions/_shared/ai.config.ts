// Single source of truth for AI settings. Plain constants only (no Node/Deno imports) so it can be
// imported by the Node maintenance scripts AND by Supabase Edge Functions (Deno).
// Changing the embedding model/dimensions/version means: new migration for the column, re-run `embed`.

/** Settings of one generation provider `ask` has code for. Which ones are called: `ask.providers`. */
export interface ProviderConfig {
  id: 'gemini' | 'groq';
  model: string;
  inputBudgetTokens: number; // instructions + schema + sources + question
  maxOutputTokens: number; // <= 800 (CLAUDE.md Stage 3)
  charsPerToken: number; // conservative estimate for Cyrillic text (see README «AI answers»)
  thinking: 'minimal' | 'low';
  timeoutMs: number;
  /** Free-tier limits as read from the provider's docs on 2026-12-04; null = not published. */
  limits: { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null };
}

const models: readonly ProviderConfig[] = [
  {
    id: 'gemini',
    // Stable, Free tier «Free of charge» (pricing page, read 2026-12-07). It rejects thinking level `minimal`.
    // Owner decision 2026-12-07: Flash first, Flash-Lite as the one retry (`ask.retry`).
    model: 'gemini-3.8-flash',
    inputBudgetTokens: 12_000,
    maxOutputTokens: 800,
    charsPerToken: 3,
    thinking: 'low',
    timeoutMs: 20_000,
    // The docs publish NO per-model free-tier numbers: they are shown per project in AI Studio (aistudio.google.com/rate-limit).
    limits: { rpm: null, rpd: null, tpm: null, tpd: null },
  },
  {
    id: 'groq',
    model: 'openai/gpt-oss-120b',
    // 8,000 tokens per minute: input + 800 output has to stay under it, with a margin for the estimate
    inputBudgetTokens: 6000,
    maxOutputTokens: 800,
    charsPerToken: 2.9, // measured 3.0-3.4 with o200k_base on real contexts
    thinking: 'low',
    timeoutMs: 20_000,
    limits: { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200_000 },
  },
];

export const aiConfig = {
  embedding: {
    provider: 'gemini',
    model: 'gemini-embedding-001', // chosen by benchmark on the real corpus, see docs/decisions in README
    dimensions: 768, // <= 2000 (pgvector HNSW limit); must equal documents.embedding vector(768)
    version: '2', // bump when the embedded text format changes. v2 = key_facts + question + text_clean (no context)
    documentTask: 'RETRIEVAL_DOCUMENT',
    queryTask: 'RETRIEVAL_QUERY', // the SAME model must embed queries
    normalize: true, // the API returns un-normalized vectors at 768 dims for this model
    maxInputChars: 6000, // far above the longest document (3,084 chars)
    // Free-tier pacing for batch embedding (25 texts per request, no 429 seen at this pace)
    batchSize: 25,
    pauseMsBetweenBatches: 14000,
    maxRetries: 6,
  },
  // «Запитати AI» (Edge Function `ask`).
  ask: {
    // Time limits of one request: everything up to the answer, then the ai_log write. Their sum stays well below the
    // site's own limit (web appConfig.askTimeoutMs), or a counted question is lost to a client timeout.
    deadlineMs: 28_000,
    logTimeoutMs: 2_000,
    // Answers per UTC day (owner decision 2026-12-04, TEMPORARY). The ONLY place with these numbers: the UI gets them
    // from the quota state of every `ask` response. A question is counted before the LLM call; the unit is given back
    // (user and global, once) only when the final status is `ai_unavailable` (owner decision 2026-12-07, #36).
    quota: {
      userPerDay: 20, // per client (HMAC of the IP; all requests without a usable address share one subject)
      globalPerDay: 150,
      // Refunds of `ai_unavailable` answers per UTC day (proposed 2026-12-07, owner to confirm): without a cap a
      // question that fails again and again would make provider calls without counting, so 20 / 150 would no longer
      // bound them. Past a cap the unit simply stays counted.
      refunds: { userPerDay: 5, globalPerDay: 50 },
    },
    retrieval: {
      topK: 15, // records from search_documents for one question (<= catalogConfig.maxSources)
      neighbors: 1, // transcript fragments of the same video added as context, on each side of a found one
      maxHints: 12, // known entities named in the question, passed to the model
      maxSynonymRows: 1000, // the PostgREST row cap; the vocabulary is far smaller
    },
    // What of each record goes into the model's context (characters)
    context: {
      summaryChars: 600,
      questionChars: 200,
      excerptChars: 700, // of text_clean: never the full text
      neighbourTopHits: 3, // previous / next fragments only for the first N transcript hits, while the budget allows
    },
    promptMaxClaims: 7, // asked of the model: 4 Ukrainian claims took 471 of the 800 output tokens
    maxVerbatimWords: 20, // a claim repeating this many words in a row of a source is dropped
    // Enabled providers, in fallback order. Gemini only (owner decision 2026-12-05); Groq is added here later.
    providers: ['gemini'] as readonly ProviderConfig['id'][],
    models,
    // One retry of a provider after a 5xx or 429 reply (#35, owner decision 2026-12-07), with a second model of the same
    // provider (same key, same input budget), after a short pause, only while the request's deadline leaves it at
    // least `minTimeoutMs`. Timeouts and invalid output are not retried.
    retry: {
      backoffMs: 1_000,
      minTimeoutMs: 5_000,
      models: { gemini: { model: 'gemini-3.5-flash-lite', thinking: 'minimal' } } as Partial<
        Record<ProviderConfig['id'], Pick<ProviderConfig, 'model' | 'thinking'>>
      >,
    },
  },
} as const;
