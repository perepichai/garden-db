# Quality checks (Stage 6)

Part of the project instructions: [CLAUDE.md](../../CLAUDE.md) (its rules apply to everything here).

- Search quality is tracked with the graded eval set `eval/queries.json` (`npm run eval`; baseline in `eval/baseline-<date>.json`; see README «Search quality eval»). Adding a source = add its graded queries, re-run, compare with the previous baseline.
- Search on source #1 (top 5): «калій», «K2O», «саммит на всл-2», «сами» (typo), «чим обробити від вишневої мухи», «заморозки під час цвітіння», «запилювач для Фолфера», «кербовка коли», «розтріскування Lapins», «схема посадки UFO», «Rita S-алелі».
- Crop/source filters: a peach query with crop=peach returns only peach material; the source filter works.
- Extensibility: add a tiny dummy second source (a few test records, another crop, deleted afterwards) through a new config without code changes — import, search, AI and «Про проєкт» pick it up.
- AI (20 questions): every claim has valid sources; an off-topic question («як вирощувати манго») → «у базі недостатньо даних»; contradictions → all versions with sources.
- Safeguards: the question number limit+1 per day from one user is rejected with user_limit_reached and the message is shown; the on-site counter matches the server data; 20 parallel requests do not bypass the quota; global limit → global_limit_reached; 429 from all providers; database unavailable → clear message on the site; the ping workflow runs both manually and on schedule; no forbidden files in git.
