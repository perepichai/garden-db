-- Embeddings (Stage 1, step 6). Model: gemini-embedding-001 at 768 dimensions (see ai.config.ts).
-- Internal columns: NOT granted to anon (the public never reads vectors or hashes).
-- embedding_model / embedding_version already exist from migration 1.

alter table public.documents
  add column embedding extensions.vector(768),
  add column embedding_dim smallint,
  add column embedding_content_hash text; -- hash of the exact text that was embedded (skip when unchanged)

-- Cosine distance (vectors are normalized). Only embedded rows are indexed.
create index documents_embedding_hnsw_idx
  on public.documents using hnsw (embedding extensions.vector_cosine_ops)
  where embedding is not null;
