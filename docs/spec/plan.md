# PR plan (branch → PR → owner squash-merges; Claude never merges)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

| # | branch | scope |
|---|---|---|
| 12 | `feat/web-json-answer-source` | `JsonAnswerSource` → real `ask`, chosen by config; `allowedOrigins` / `ALLOWED_ORIGINS` for the site |
| 13 | `test/agentic-ui-quality` | `eval/ask-queries.json`: ≥ 1 question per intent + the Stage 6 AI checks; manual run (spends free quota); bundle size report |

**PR 12, timeouts:** the site cuts a request after `appConfig.requestTimeoutMs` (8 s), while `ask` may spend retrieval plus 20 s per provider. The `ask` call needs its own, longer client timeout, and the server an overall deadline below it; otherwise the user loses a counted question to a client timeout.

After PR 13: separate design pass → pre-deploy checklist → first public deploy only with the owner's explicit OK.
