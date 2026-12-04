// The query vector of a search / question: cache -> budget -> provider. Shared by `search` and `ask` (same cache, same
// circuit breaker; each caller brings its own budget reservation). Never throws: any trouble means "no vector" and the
// caller searches with full-text + trigram only. Web APIs only; unit-tested under Node through the handlers.
import { aiConfig } from './ai.config.ts';
import type { GateDeps, GateEnv, serviceRpc } from './edge.ts';
import { gateConfig } from './gate.config.ts';
import { hmacHex, normalizeVector } from './gate.ts';

export interface VectorDeps extends GateDeps {
  env: GateEnv & { geminiKey: string };
}

/** `reserve` answers 'ok' or why not; `release` gives a reservation back after a transient provider failure. */
export interface EmbeddingBudget {
  reserve: () => Promise<unknown>;
  release: () => Promise<unknown>;
}

export interface QueryVector {
  vec: number[] | null;
  vectors: 'cache' | 'fresh' | 'none';
  reason?: string;
}

/** The provider call for ONE query vector. Returns the vector, or a failure kind. */
const embed = async (deps: VectorDeps, text: string): Promise<{ vec: number[] } | { fail: 'rate' | 'transient' }> => {
  const cfg = aiConfig.embedding;
  let res: Response;
  try {
    res = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:embedContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': deps.env.geminiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ content: { parts: [{ text }] }, taskType: cfg.queryTask, outputDimensionality: cfg.dimensions }),
      signal: AbortSignal.timeout(gateConfig.embedding.requestTimeoutMs),
    });
  } catch {
    return { fail: 'transient' };
  }
  if (res.status === 429 || res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    return { fail: 'rate' };
  }
  if (!res.ok) {
    await res.body?.cancel();
    return { fail: 'transient' };
  }
  const j = (await res.json().catch(() => null)) as { embedding?: { values?: unknown } } | null;
  const vec = normalizeVector(j?.embedding?.values, cfg.dimensions);
  return vec ? { vec } : { fail: 'transient' };
};

/** `key` = the case-folded normalized text (cache identity), `display` = what is embedded (see normalizeQuery). */
export const queryVector = async (
  deps: VectorDeps,
  rpc: ReturnType<typeof serviceRpc>,
  { key, display }: { key: string; display: string },
  budget: EmbeddingBudget,
): Promise<QueryVector> => {
  const ecfg = gateConfig.embedding;
  let hash: string;
  try {
    hash = await hmacHex(deps.env.hmacSecret, 'q:' + key);
    const cached = (await rpc('gate_embedding_get', { p_hash: hash })) as string | null;
    if (typeof cached === 'string') {
      const arr = JSON.parse(cached) as unknown;
      if (Array.isArray(arr) && arr.length === aiConfig.embedding.dimensions) return { vec: arr as number[], vectors: 'cache' };
    }
  } catch {
    return { vec: null, vectors: 'none', reason: 'unavailable' };
  }
  let status: unknown;
  try {
    status = await budget.reserve();
  } catch {
    return { vec: null, vectors: 'none', reason: 'unavailable' };
  }
  if (status !== 'ok') return { vec: null, vectors: 'none', reason: String(status) };

  const out = await embed(deps, display);
  if ('fail' in out) {
    try {
      if (out.fail === 'rate') await rpc('gate_embedding_breaker_trip', { p_seconds: ecfg.breakerSeconds });
      else await budget.release();
    } catch {
      /* the next request will find out */
    }
    return { vec: null, vectors: 'none', reason: out.fail === 'rate' ? 'provider_limit' : 'provider_error' };
  }
  try {
    await rpc('gate_embedding_store', { p_hash: hash, p_embedding: out.vec, p_ttl_seconds: ecfg.cache.ttlSeconds, p_max_rows: ecfg.cache.maxRows });
  } catch {
    /* a failed cache write only costs a later re-embedding */
  }
  return { vec: out.vec, vectors: 'fresh' };
};
