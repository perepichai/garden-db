// One generation call to one provider. Never throws and never logs: the caller decides about the fallback.
import type { ProviderConfig } from '../_shared/ai.config.ts';
import { providerSchema } from './provider-schema.ts';

export interface ModelRequest {
  system: string;
  user: string;
}

/** Why a call failed. MUST match the ai_log.attempts check (migration 20261207120000); ai-log-db.test.ts ties them. */
export const FAILURE_REASONS = ['rate', 'timeout', 'http', 'invalid'] as const;

export type ModelReply =
  | { ok: true; output: unknown; usage: { input: number | null; output: number | null; thinking: number | null } }
  | { ok: false; reason: (typeof FAILURE_REASONS)[number]; status?: number; detail?: string; retryAfterMs?: number };

/**
 * How long the provider asks us to wait, in ms: the `Retry-After` header (seconds or an HTTP date) or, for Gemini, the
 * `retryDelay` of a RetryInfo detail in the error body («"retryDelay": "17s"»). Undefined when neither is given.
 */
export const retryAfterMs = (headers: Headers, body: string, now = Date.now()): number | undefined => {
  const h = headers.get('retry-after')?.trim();
  if (h) {
    if (/^\d+(\.\d+)?$/.test(h)) return Math.round(Number(h) * 1000);
    const at = Date.parse(h);
    if (!Number.isNaN(at)) return Math.max(at - now, 0);
  }
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? Math.round(Number(m[1]) * 1000) : undefined;
};

interface Wire {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  read: (j: any) => { text: string | null; finish: string | null; usage: [unknown, unknown, unknown] };
}

const wires: Record<ProviderConfig['id'], (p: ProviderConfig, key: string, r: ModelRequest) => Wire> = {
  gemini: (p, key, r) => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent`,
    headers: { 'x-goog-api-key': key },
    body: {
      systemInstruction: { parts: [{ text: r.system }] },
      contents: [{ role: 'user', parts: [{ text: r.user }] }],
      generationConfig: {
        maxOutputTokens: p.maxOutputTokens,
        responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: providerSchema() } },
        thinkingConfig: { thinkingLevel: p.thinking.toUpperCase() },
      },
    },
    read: (j) => ({
      text:
        j?.candidates?.[0]?.content?.parts
          ?.filter((x: any) => !x?.thought && typeof x?.text === 'string')
          .map((x: any) => x.text)
          .join('') || null,
      finish: j?.candidates?.[0]?.finishReason ?? null,
      usage: [j?.usageMetadata?.promptTokenCount, j?.usageMetadata?.candidatesTokenCount, j?.usageMetadata?.thoughtsTokenCount],
    }),
  }),
  groq: (p, key, r) => ({
    url: 'https://api.groq.com/openai/v1/chat/completions',
    headers: { authorization: `Bearer ${key}` },
    body: {
      model: p.model,
      messages: [
        { role: 'system', content: r.system },
        { role: 'user', content: r.user },
      ],
      max_completion_tokens: p.maxOutputTokens,
      reasoning_effort: p.thinking,
      include_reasoning: false,
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: providerSchema() } },
    },
    read: (j) => ({
      text: typeof j?.choices?.[0]?.message?.content === 'string' ? j.choices[0].message.content : null,
      finish: j?.choices?.[0]?.finish_reason ?? null,
      usage: [j?.usage?.prompt_tokens, j?.usage?.completion_tokens, j?.usage?.completion_tokens_details?.reasoning_tokens],
    }),
  }),
};

const num = (x: unknown): number | null => (typeof x === 'number' ? x : null);

export const callModel = async (
  fetcher: typeof fetch,
  provider: ProviderConfig,
  key: string,
  request: ModelRequest,
): Promise<ModelReply> => {
  const wire = wires[provider.id](provider, key, request);
  let res: Response;
  let j: any;
  try {
    res = await fetcher(wire.url, {
      method: 'POST',
      headers: { ...wire.headers, 'content-type': 'application/json' },
      body: JSON.stringify(wire.body),
      signal: AbortSignal.timeout(provider.timeoutMs),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const detail = body.slice(0, 600);
      const wait = retryAfterMs(res.headers, body);
      // 413: Groq's reply to a request over its token limit
      const reason = res.status === 429 || res.status === 413 ? 'rate' : 'http';
      return { ok: false, reason, status: res.status, detail, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
    }
    j = await res.json();
  } catch (e) {
    return { ok: false, reason: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'http' };
  }
  const { text, finish, usage } = wire.read(j);
  const invalid = (detail: string): ModelReply => ({ ok: false, reason: 'invalid', detail });
  if (text === null) return invalid(`no text, finish=${finish}`);
  try {
    return { ok: true, output: JSON.parse(text), usage: { input: num(usage[0]), output: num(usage[1]), thinking: num(usage[2]) } };
  } catch {
    return invalid(`not JSON, finish=${finish}`);
  }
};
