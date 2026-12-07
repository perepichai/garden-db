# AI answers: Edge Function `ask` (Stage 3)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here). Model instructions and evidence rules: CLAUDE.md «Evidence rules». Response contract (claims + blocks; binding for this stage): [agentic-ui.md](agentic-ui.md). Gate: [edge-security.md](edge-security.md).

1. Quotas: globally 150 answers/day, 20 questions/day per user (owner decision 2026-12-04, TEMPORARY; both numbers live in config, e.g. `ai.config.ts` / the settings row, and are never hardcoded in code or UI strings; no frequency limit — the user may ask questions back to back); the day is counted in UTC. Reservation is atomic via a PostgreSQL RPC (check + increment in a single transaction). User = HMAC-SHA256(IP, secret); the raw IP is never stored. Question ≤ 500 characters; max_output_tokens ≤ 800. Every `ask` response returns the quota state: { user_remaining, user_limit, global_exhausted, resets_at (ISO, UTC) }. When exhausted — a dedicated response code: user_limit_reached or global_limit_reached. Refund (owner decision 2026-12-07, #36): when the FINAL status is `ai_unavailable` the question's user and global unit is given back, once, through `ask_quota_refund` (service role only; it deletes the request's own reservation row, so a refund can never exceed what was reserved). Never for the limit statuses (they count nothing), never for `ok` / `not_found`.
2. Question embedding → search_documents (respecting the user's active filters) → top 12–15 documents; for transcript fragments add neighboring fragments of the same media item (prev/next) as context; hidden documents and sources excluded.
3. Model instructions: CLAUDE.md «Evidence rules».
4. The model returns JSON: { claims: [{ text, source_ids[] }], not_found: bool }. The server drops source_ids not present in this query's search results; claims without valid sources are not shown; if evidence is insufficient — «у базі недостатньо даних».
5. Providers (owner decision 2026-12-05: Groq is NOT connected for now; the project launches with Gemini only): Gemini (Free): Flash (`gemini-3.8-flash`) first; on a 5xx or 429 ONE retry with Flash-Lite (`gemini-3.5-flash-lite`) after ~1 s, only if the 28 s deadline still leaves it `ask.retry.minTimeoutMs` (owner decision 2026-12-07, #35); timeouts and invalid output are not retried → refusal with search results (`ai_unavailable` → fallback search). Each failed attempt, the retry included, leaves one code in `attempts`.
6. To the client: claims with clickable [n] + list of sources (id, source name, type, url, date) + quota state.
7. ai_log: question, source_ids, provider, not_found, name_flag (boolean), attempts (one reason code per failed provider attempt, e.g. `gemini:http:503`, `gemini:timeout`, `gemini:invalid`; codes only, never response bodies), time. No IP and no personal data.
8. Time: the server has an overall deadline (`ask.deadlineMs` + `ask.logTimeoutMs`; the ai_log write and the refund share the second limit, side by side) well below the site's own limit for `ask` (`appConfig.askTimeoutMs`), or the user loses a counted question to a client timeout. The site never retries an `ask` request.

**Later:** Groq (Free plan only) as a second provider: the code is kept, disabled by `ask.providers` in `ai.config.ts`; before enabling it, check the CURRENT official docs for structured output and free-tier limits (do not rely on memory; confirm on the account's Limits page) and verify with one real call counted against the daily budget (not done yet).

## Model output and free text

- A separate provider-compatible JSON Schema export is sent to the model; the zod schema stays the source of truth: the model output is validated with zod after parsing.
- `variety` and `value`: run through the synonyms vocabulary; unknown → dropped or shown as plain text without a fact.
- `subjects`, `context`, `topic`, `qualifier`: strip URLs/HTML, cap the length, run the name_flag check;
- `dispute_ids`: keep only PUBLISHED disputes visible to anon;
- nothing in these fields may carry an agronomic fact that is not backed by a claim with `source_ids`.
- the UI builds «[claim], якщо [qualifier]»: the prompt asks for a one-sentence claim when it has a `qualifier` (otherwise the condition lands on the last sentence only), and for a qualifier that is a bare condition (no leading «якщо», no final punctuation), phrased to read after «якщо»;
- A `qualifier` is used only for a Ukrainian answer (the UI word is «якщо»); in other languages the condition goes inside the claim.
- duplicates pass the shared schemas: a second cell of the same subject in a comparison row is silently not shown (with its claims), and a repeated variety attribute `key` gives a repeated track key. The server validation merges or drops them (and the schema may reject them).
