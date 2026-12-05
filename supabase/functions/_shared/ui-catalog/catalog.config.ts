// Limits of the closed UI block catalog (CLAUDE.md «Agentic UI v1»). Plain constants only (no Node/Deno imports):
// imported by the Edge Function `ask` (Deno), the Node unit tests and the Angular app (web/, via a tsconfig path).
// AI quotas (per-user / global answers per day) are NOT here: they go into ai.config.ts (`ask` section).

export const catalogConfig = {
  // Question / search query length (characters). The ONE value for the web app (search box and «Запитати»); the
  // search gate has its own copy (gateConfig.request.maxQueryChars), kept equal by a unit test.
  maxQuestionChars: 500,
  maxBlocks: 3, // blocks per answer
  maxClaimsPerAnswer: 24, // claims per response, all blocks together
  maxClaimsPerRef: 8, // claim ids in one `answer` block / list item / attribute / cell / dispute position
  maxClaimChars: 400, // one claim = one short paragraph
  maxQualifierChars: 80, // «на ВСЛ-2», «у Криму» …
  maxSourcesPerClaim: 6,
  maxSources: 15, // = the retrieval top-k upper bound
  maxLabelChars: 40, // free row / list labels: carry no facts
  maxTopicChars: 120,
  maxValueChars: 80, // one value_list item (a variety, a rootstock, a short value)
  maxListItems: 12,
  maxAttributes: 16, // variety_card attributes (the crop's config list)
  maxComparisonRows: 12,
  comparisonSubjects: { min: 2, max: 4 },
  disputePositions: { min: 2, max: 4 },
  maxClarifications: 3, // settled disputes shown with one answer
  // SourceRef.summary = the SAME «коротко» as in search results: truncateSummary() mirrors the SQL kf_prefix.
  summaryChars: 260, // code points, like SQL left(); MUST equal settings.search.snippet_chars in the database
  maxSummaryChars: 400, // UTF-16 cap of the client schema (> summaryChars + «…» for ordinary text)
  maxTextChars: 200, // source names, media titles, variety names
} as const;
