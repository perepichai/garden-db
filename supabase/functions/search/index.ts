// Edge Function `search` (Supabase Edge Runtime, Deno). All logic lives in ./handler.ts so it can be unit-tested under Node.
// Deploy WITHOUT gateway JWT verification (`--no-verify-jwt`): the project uses publishable keys, which are not JWTs;
// the function does its own abuse control (per-user rate limits, embedding budget) and CORS.
import { createHandler } from './handler.ts';

Deno.serve(
  createHandler({
    env: {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      hmacSecret: Deno.env.get('HMAC_SECRET') ?? '',
      geminiKey: Deno.env.get('GEMINI_API_KEY') ?? '',
      extraOrigins: (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    },
    fetch: globalThis.fetch,
    log: (event) => console.log(JSON.stringify(event)),
  }),
);
