# Agentic UI v1 (AI-first) — owner decisions 2026-12-04

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

Binding for Stage 3 (`ask`) and Stage 5 (UI). Stage 7 later swaps the transport only (see [stage7-agui.md](stage7-agui.md) «Stage 7 mapping»).

UI side of Agentic UI v1 (status wording, sources sheet, UI copy, Angular architecture, tokens): [ui.md](ui.md).

### Principle
The model NEVER generates HTML or free-form UI. It picks blocks from a CLOSED catalog and fills their typed props; every fact in a block is a claim that references database records (`source_ids`). The server (Edge Function `ask`) validates everything; the client re-validates with the same schemas and only renders.

### Product shape
- The home page (`#/`) is the AI question page: one text field + «Запитати» button. The regular search UI is NOT deleted: route `#/search` stays in the code, unlinked from navigation, and its results list is reused as the **fallback search** component.
- Fallback search is shown automatically when the answer cannot come from AI: `user_limit_reached`, `global_limit_reached`, `ai_unavailable` (all providers failed / timeout). `not_found` shows only its text: no search button and no fallback (owner decision 2026-12-04). This keeps the site useful without AI (progressive enhancement rule still holds).
- Fallback search calls the existing `search` Edge Function (`Api.search` → `{ rows, facets, vectors, degraded }`) with the same question text and keeps its existing behaviour: `degraded` note, 429 → «Забагато запитів…», database unavailable → «База тимчасово недоступна…». Facets are not shown in the fallback (results only).
- One question = one independent request (no chat history in v1). Every request goes to the model, greetings and off-topic included (no pre-filter); off-topic → `not_found`.
- No clarification chips / follow-up suggestions. An ambiguous question is answered on its broadest reasonable reading.
- No cancel button. Quota is reserved before the LLM call and is not refunded.

### Intent taxonomy (decided by the model)
The server first detects known entities (varieties, rootstocks, terms) in the question via the `synonyms` table and passes them to the model as hints.

| intent | typical question | default blocks |
|---|---|---|
| answer | «чим обробити від вишневої мухи», «калій» | `answer` |
| variety | «розкажи про Кордію», «Rita S-алелі» | `variety_card` |
| compare | «Порівняй Summit і Lapins на ВСЛ-2» | `comparison` (+ `variety_card`s if useful) |
| list | «Які запилювачі для Кордії?» | `value_list` |
| timing | «коли робити кербовку» | `answer` with `emphasis: 'timing'` (no timeline and no visual difference in v1: no «Коли» label, owner decision 2026-12-04) |
| not_found | «як вирощувати манго» / no evidence | `not_found` (always the only block) |

- `disputes` is an add-on block, not an intent: added when a PUBLISHED dispute matches, or when claims from different documents disagree.
- Uncertain between an intent and `answer` → `answer`. Uncertain between two components → both, within the block limit.

### Response envelope (`ask` → client)
```ts
AskResponse = {
  status: 'ok' | 'not_found' | 'user_limit_reached' | 'global_limit_reached' | 'ai_unavailable';
  claims: { id: string; text: string; source_ids: number[]; qualifier?: string }[];
  blocks: Block[];          // 1..config.maxBlocks (start: 3); order chosen by the model
  sources: SourceRef[];     // built by the SERVER from the DB, never by the model
  clarifications?: { dispute_id: number; status: 'resolved' | 'conditional'; caption?: string; text: string; source_ids: number[] }[];
                            // SERVER only: settled disputes touching the answer («Уточнено автором» / «Залежить від умов»,
                            // replaced by `caption` when the owner's review gives the dispute its own)
  quota: { user_remaining: number; user_limit: number; global_exhausted: boolean; resets_at: string };
};
SourceRef = { id: number; source_name: string; doc_type: string; url: string /* https, with timestamp */;
              date: string | null; date_approx: boolean; media_title: string | null;
              time: string | null; summary: string /* key_facts, snippet_kind=summary */ };
```
- The model returns only `claims` + `blocks` (JSON). Blocks reference claims by id; claims carry `source_ids`. Evidence validation therefore happens in one place.

- Claim text: plain text, ≤ `config.maxClaimChars`, in the question's language; URLs/HTML/markup stripped (see CLAUDE.md «Evidence rules»). `qualifier` = a condition such as «на ВСЛ-2».
- Never in the response: commenters' questions, names of private persons, full texts.
- `SourceRef.summary` is the same cut as the search snippet (`truncateSummary()` mirrors the SQL `kf_prefix`; `catalogConfig.summaryChars` = `settings.search.snippet_chars`); an empty summary (`null` or `''`) is valid. The server builds `SourceRef.summary` with `truncateSummary()` (the client schema caps it at `maxSummaryChars` and would otherwise drop the source together with the claims citing it). If `settings.search.snippet_chars` changes, change `catalogConfig.summaryChars` too.

### Block catalog (closed)
| view | props (zod) | notes |
|---|---|---|
| `answer` | `{ claim_ids: string[1..8], emphasis?: 'timing' }` | claims as short paragraphs |
| `variety_card` | `{ crop, variety, attributes: { key, status, claim_ids }[] }` | `crop` = crop slug; `variety` = canonical name from synonyms; `key` ∈ crop's attribute config. **Server adds every missing config attribute as `not_found`** and sends Ukrainian labels, so the client knows nothing crop-specific |
| `comparison` | `{ crop, subjects: string[2..4], context?: string[], rows: { key? , label?, cells: { subject, status, claim_ids }[] }[] }` | row = config attribute `key`, or a free `label` ≤ 40 chars for non-variety comparisons (rootstocks, practices); the label carries no facts |
| `value_list` | `{ label, items: { value, claim_ids, status? }[] }` | variety/rootstock values are checked against synonyms server-side |
| `disputes` | `{ dispute_ids?: number[], topic, positions: { claim_ids }[2..] }` | only published + visible disputes; no verdict |
| `not_found` | `{ reason: 'out_of_scope' \| 'insufficient' }` | exclusive |

Validation rules (server; the client repeats them):
- A block failing its schema is dropped; the others stay. Unknown `view` → treated as `answer` if it carries claim ids, else dropped. Zero blocks left → `not_found`.
- Claim ids must exist; `source_ids` must be in THIS query's retrieved set; claims without valid sources are dropped; blocks left empty are dropped.

### Attribute status (internal only, never shown as a label)
Statuses `confirmed | conditional | disputed | not_found` stay in the data. The model proposes a status; the server enforces:
- `not_found` ⇔ 0 valid claims;
- `conditional` requires a claim with `qualifier`, otherwise → `confirmed`;
- `disputed` requires a linked published dispute OR ≥ 2 claims from ≥ 2 different documents (different `content_hash`), otherwise → `confirmed`.

### Streaming
Unverified model text is never displayed. v1 has no streaming. Later, stream only progress steps («шукаю в джерелах», «знайдено N записів», «складаю відповідь») and whole, server-validated blocks — never token-by-token claims.

### Config (no hardcoding)

`maxBlocks` (3), `maxClaimChars`, `maxClaimsPerAnswer`, per-crop attribute keys + Ukrainian labels, per-user and global AI limits (values: [ask.md](ask.md)). AI limits go into `supabase/functions/_shared/ai.config.ts` (new `ask` section), next to the embedding settings.
