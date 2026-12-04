// Single source of truth for AI settings. Plain constants only (no Node/Deno imports) so it can be
// imported by the Node maintenance scripts AND by Supabase Edge Functions (Deno).
// Changing the embedding model/dimensions/version means: new migration for the column, re-run `embed`.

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
    // Answers per UTC day (owner decision 2026-12-04, TEMPORARY). The ONLY place with these numbers: the UI gets them
    // from the quota state of every `ask` response. A question is counted before the LLM call and never refunded.
    quota: {
      userPerDay: 20, // per client (HMAC of the IP; all requests without a usable address share one subject)
      globalPerDay: 150,
    },
    retrieval: {
      topK: 15, // records from search_documents for one question (<= catalogConfig.maxSources)
      neighbors: 1, // transcript fragments of the same video added as context, on each side of a found one
      maxHints: 12, // known entities named in the question, passed to the model
      maxSynonymRows: 1000, // the PostgREST row cap; the vocabulary is far smaller
    },
  },
} as const;
