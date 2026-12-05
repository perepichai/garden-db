# Pre-generated summaries (Stage 4, `summaries` table)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

- A script generates, with the same RAG approach (with pauses; Ollama or Gemini), variety cards and topic summaries per crop (for source #1: planting schemes, notching, pruning UFO/KGB/spindle, fertilizing, irrigation, cherry fruit fly, spring frosts, etc.).
- Variety card attributes are defined per crop in config (e.g. sweet_cherry: ripening, fruit, s_alleles, pollinators, cracking, winter_hardiness, rootstocks, yield). Each attribute has a status confirmed | disputed | conditional | not_found plus sources (which may come from several sources); not_found is never filled with the model's own knowledge.
- Summaries are regenerated when new sources are added; changed summaries go back to draft.
- Summary status draft → I edit/review → published.
- Summary pages work without AI quotas.
