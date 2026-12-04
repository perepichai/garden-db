// Usage: node --env-file=.env scripts/llm-probe.ts <gemini|groq>
// ONE real generation call with exactly what `ask` sends (provider-compatible schema, prompt, limits), on invented
// placeholder sources (nothing from the corpus). It spends one request of the provider's free quota: reserve it in the
// daily budget first (see README «AI answers»). Prints codes, token counts and the validated answer; never the key.
import { aiConfig } from '../supabase/functions/_shared/ai.config.ts';
import { askResponseSchema } from '../supabase/functions/_shared/ui-catalog/schemas.ts';
import { finishAnswer } from '../supabase/functions/ask/answer.ts';
import { buildRequest } from '../supabase/functions/ask/generate.ts';
import { callModel } from '../supabase/functions/ask/providers.ts';
import { buildContext, type ContextDoc, type Retrieval } from '../supabase/functions/ask/retrieval.ts';

const provider = aiConfig.ask.providers.find((p) => p.id === process.argv[2]);
if (!provider) throw new Error('usage: llm-probe.ts <gemini|groq>');
const key = process.env[provider.id === 'gemini' ? 'GEMINI_API_KEY' : 'GROQ_API_KEY'];
if (!key) throw new Error(`the ${provider.id} key is missing in .env`);

const doc = (id: number, text: string): ContextDoc => ({
  id, source_id: 'probe', source_name: 'Пробне джерело', doc_type: 'article', question: null, key_facts: text, text_clean: text,
  language: 'uk', url: `https://example.org/${id}`, media_title: null, timestamp_start: null, timestamp_end: null, date: null,
  date_approx: false, speaker_roles: [], crops: ['sweet_cherry'], content_hash: `probe${id}`, neighbor_of: null,
});
const docs = [
  doc(1, 'Вигаданий сорт Альфа достигає в червні, плід темно-червоний. Запилювач: сорт Бета.'),
  doc(2, 'Вигаданий сорт Альфа на вигаданій підщепі П-1 достигає на тиждень раніше.'),
  doc(3, 'Для сорту Альфа запилювачем називають сорт Гамма.'),
];
const synonyms = ['Альфа', 'Бета', 'Гамма'].map((v) => ({ entity_type: 'variety', canonical: v, variants: [] }));
const retrieval: Retrieval = { context: buildContext([1, 2, 3], docs), disputes: [], synonyms, hints: [{ type: 'variety', name: 'Альфа' }], vectors: 'none' };
const question = 'Розкажи про сорт Альфа: коли достигає і які запилювачі?';

const built = buildRequest(retrieval, question, provider);
console.log(`${provider.id} ${provider.model}: estimated input ${built.tokens} tokens`);
const started = Date.now();
const reply = await callModel(fetch, provider, key, built.request);
console.log(`reply in ${Date.now() - started} ms`);
if (!reply.ok) {
  console.log(`FAILED ${reply.reason} ${reply.status ?? ''}\n${reply.detail ?? ''}`);
  process.exit(1);
}
console.log('usage', JSON.stringify(reply.usage));
console.log('raw output', JSON.stringify(reply.output));
const out = finishAnswer(reply.output, { entries: built.context.entries, disputes: [], synonyms, question });
askResponseSchema.parse({ ...out.answer, quota: { user_remaining: 0, user_limit: 1, global_exhausted: false, resets_at: new Date().toISOString() } });
console.log('validated answer', JSON.stringify({ status: out.answer.status, claims: out.answer.claims, blocks: out.answer.blocks, nameFlag: out.nameFlag }, null, 1));
