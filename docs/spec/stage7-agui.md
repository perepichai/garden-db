# Agentic UI: CopilotKit + AG-UI (Stage 7, only after my OK on Stage 6)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

- MIT packages only: @copilotkit/angular, @ag-ui/client, @ag-ui/core (+ peer dependencies). NO Copilot Cloud, NO CopilotKit keys or paid plans, NO separate Node server: connect via selfManagedAgents.
- `ask` becomes AG-UI compatible (RunAgentInput → AG-UI events over SSE). All Stage 3 rules (quotas, quota state, evidence validation, providers) still apply; only verified claims are shown.
- Prototype first: do the @ag-ui/* packages work in Supabase Edge Runtime (Deno)? If not — emit AG-UI events manually and explain the decision.
- Frontend tools: one per block view — show_answer, show_variety_card, show_comparison, show_value_list, show_disputes, show_not_found (args = server-validated block props), plus optional apply_search_filters(filters) (opens the fallback search); see «Stage 7 mapping» below. Only these tools and only data from the database; arguments are validated (zod).
- UI: chat as a side panel/page; the site works without the chat; streaming, «шукаю в базі…», «зупинити»; counter and limit messages — as in Stage 5.
- Checks: «Порівняй Summit і Lapins на ВСЛ-2», «Покажи все про калій», «Покажи пізні сорти черешні без розтріскування», an off-topic question; report bundle size before/after.

### Stage 7 mapping (AG-UI)
- Each validated block = a frontend tool call named after its view (`show_answer`, `show_variety_card`, `show_comparison`, `show_value_list`, `show_disputes`, `show_not_found`); args = server-validated props. Frontend tool handlers = the same registry.
- Progress = `STEP_STARTED` / `STEP_FINISHED`; claims, sources and quota = state events.
- `apply_search_filters` (optional) = open the fallback search with filters. `show_sources` is dropped (sources arrive with claims).
