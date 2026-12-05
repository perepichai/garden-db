# UI (Stage 5 and the UI side of «Agentic UI v1», owner decisions 2026-12-04)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here). Takedown contact and public snippets: CLAUDE.md «Privacy». Answer contract: [agentic-ui.md](agentic-ui.md).

## Stage 5. Pages and site

- A neutral site and domain name, NOT tied to any source name and not to a single crop (suggest 3–5).
- Home: the AI question page at `#/` — see [agentic-ui.md](agentic-ui.md). The search UI stays at `#/search` (unlinked from navigation) and is reused as the fallback search.
- Pages: crop, variety, topic, source (description + its materials), media item (fragments + answers), «Про проєкт».
- AI limit on the site: texts as in «Agentic UI v1» → «UI copy» (plain language). All numbers come ONLY from the quota state returned by `ask` (`user_limit`, `user_remaining`), never from literals in the UI; the reset time is shown in the browser's time zone (from `resets_at`).
- «Про проєкт» page: an unofficial aggregator not affiliated with any of the listed sources; the list of sources is rendered from the sources table (name, link, attribution_text, collection date); disclaimers (not agronomic advice; experience of specific growers in specific conditions; prices are outdated; AI can be wrong — check the sources); a section about the AI limit (why it exists — free AI services with daily quotas; how many questions; when it resets; search and pages are unlimited); AI questions are sent to Google, and free tiers may use data to improve their services; contact for correction or removal requests.
- Optional: Supabase Storage for diagrams (SVG: UFO, KGB, slender spindle, planting scheme), linked to documents/summaries. Videos — only the official YouTube embed or links.

## Attribute status: UI wording

UI wording (plain language for non-technical users):
- confirmed → just the value + source chip;
- conditional → «[значення], якщо [умова]» + chip;
- disputed → soft note «Джерела кажуть різне:» with each version + its chip; under a `disputes` block: «Відкрийте обидва джерела й вирішіть самі.» (counted by different sources: one → «Відкрийте джерело…», more than two → «Відкрийте усі джерела…»);
- not_found attributes are collapsed into one line at the bottom of the card: «Немає даних про: плід, S-алелі, урожайність.»

### Sources in the UI
- Every claim ends with a small violet **source chip** (document icon + «джерело» / «2 джерела» / «5 джерел», Ukrainian plurals via `Intl.PluralRules('uk')`). No bare numbers.
- Tap → one page-level sheet «Звідки це» (a native modal `<dialog>`: bottom sheet on mobile, a centered panel ≥ md, not anchored to the chip; Esc / «Закрити» / backdrop close it and focus returns to the chip) listing the claim's sources: media title, source name, date (≈), «Коротко:» + summary (original language), link «Дивитися з 12:34» for a video moment, otherwise the source-neutral «Відкрити оригінал ↗» (no source names in UI copy, same as the search cards).

- An empty summary (`null` or `''`, i.e. an empty key_facts — the search SQL already returns `''`) is a VALID state: the source and the claims citing it are never dropped for it; the sheet then shows only the source line and the «Дивитися з…» link, without the «Коротко:» label. The summary text is the same cut as the search snippet (`truncateSummary()` mirrors the SQL `kf_prefix`; `catalogConfig.summaryChars` = `settings.search.snippet_chars`). The server builds `SourceRef.summary` with `truncateSummary()` (the client schema caps it at `maxSummaryChars` and would otherwise drop the source together with the claims citing it). If `settings.search.snippet_chars` changes, change `catalogConfig.summaryChars` too.

### UI copy (Ukrainian)
- Field placeholder: «Напишіть питання своїми словами»; button «Запитати» with the AI sparkle icon.
- Quota hint: «Сьогодні ще N питань» (numbers ONLY from `quota`, plural forms via `Intl.PluralRules`).
- Loading: «Шукаю відповідь у джерелах…».
- `user_limit_reached`: «Питання на сьогодні закінчились. Нові будуть о HH:MM. А поки ось матеріали за вашим запитом.» (time from `resets_at`, browser time zone).
- `global_limit_reached`: «Сьогодні AI-відповіді закінчились для всіх. Нові будуть о HH:MM. А поки ось матеріали за вашим запитом.»
- `ai_unavailable`: «Зараз не вдалося отримати відповідь. Ось матеріали за вашим запитом.»
- `not_found`: «На жаль, у нашій базі про це нічого немає» / «Ми не вигадуємо відповідей: показуємо лише те, що є в джерелах.» (no button).
- Nothing under an answer (owner decision 2026-12-04: no «Не те, що шукали?» line).

### Angular architecture (web/)
- `supabase/functions/_shared/ui-catalog/`: schemas for `AskResponse`, every block's props, `SourceRef`; view list; placeholder fixtures. Same pattern as `_shared/ai.config.ts` / `gate.config.ts` (no Node/Deno-specific imports), so it is bundled with the function on deploy, unit-tested under Node in `functions-ci`, and imported by `web/` through a tsconfig path mapping. Single source of truth.
- Validation library: zod 4 (MIT), owner decision 2026-12-04 (confirmed after re-check). Consequences: `functions-ci` gets an install step (`npm ci`, root `package.json`), Deno imports `npm:zod@4`; report the web bundle size before/after in PR 1. One schema gives runtime validation on both sides AND a JSON Schema for the model's structured output (verify what Gemini / Groq accept).
- `ask/blocks/registry.ts`: `view → { schema, load: () => import(component) }`. A test asserts schema views and registry entries match 1:1.
- Rendering: `answer-view` → `block-host` per block → `ngComponentOutlet` with the lazily loaded component and `{ props }` inputs. `AnswerContext` (claims and sources by id) is provided by `answer-view` via DI; blocks render claims through a shared `claim` component (text + `source-chip`).
- Transport behind an interface: `AnswerSource.ask(question): Observable<AnswerEvent>` with events `progress | result | quota | error`. v1 implementations: `FixtureAnswerSource` (dev/tests, no network) and `JsonAnswerSource` (one POST to `ask`). Stage 7 adds `AgUiAnswerSource`; components do not change.
- State: a signals store `idle | loading | done | limited | error` + response + quota.
- URL: the question is NOT put in the URL (`#/` stays clean). The last question + answer are kept in `sessionStorage` (try/catch, optional) so a reload restores them without a new request.
- Security: model text rendered only via interpolation (never `innerHTML`); links through `safeHttpsUrl`; CSP unchanged.

### Design tokens
Add to `@theme inline` in `web/src/styles.css` (light + dark): `ai` / `ai-contrast` (blue, AI actions only), `src` / `src-bg` / `src-line` (violet, source chips), `note` / `note-line` (soft amber, «Джерела кажуть різне»), `scrim`. Components use role names only. Colors are provisional: a separate design pass (palette variants, typography, site name, logo) happens before the first public deploy. The sparkle icon is an own inline SVG (no icon package).

### Frontend security

- XSS: HTML-escape the snippet FIRST, then convert the highlight sentinels (U+E000/U+E001) to `<mark>` pair-aware (an unmatched sentinel is dropped). Links are `https:` only. A strict CSP via `<meta>` (GitHub Pages sends no headers).
- Model text is rendered only via interpolation (never `innerHTML`); links through `safeHttpsUrl`.
