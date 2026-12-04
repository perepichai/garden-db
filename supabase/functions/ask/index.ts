// Edge Function `ask` (Supabase Edge Runtime, Deno). All logic lives in ./handler.ts so it can be unit-tested under Node;
// ./deno.json maps `zod` for the shared UI catalog. Deploy only with the owner's explicit OK, WITHOUT gateway JWT
// verification (`--no-verify-jwt`), like `search`.
import { createHandler } from './handler.ts';

Deno.serve(
  createHandler({
    env: {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      hmacSecret: Deno.env.get('HMAC_SECRET') ?? '',
      geminiKey: Deno.env.get('GEMINI_API_KEY') ?? '',
      groqKey: Deno.env.get('GROQ_API_KEY') ?? '',
      extraOrigins: (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    },
    fetch: globalThis.fetch,
    log: (event) => console.log(JSON.stringify(event)),
  }),
);
