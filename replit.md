# SwimPlan project requirements (local edition)

- Run entirely from this workspace with no external auth or database service.
- Real accounts: email + password stored in SQLite with scrypt hashes and
  httpOnly cookie sessions. No demo or shared identities.
- All app data is stored in SQLite (`data/forge.sqlite`).
- Workout generation uses the Kilo Gateway free/keyless lane, streamed to the
  browser over SSE with live progress, with a local deterministic planner as
  offline fallback. No API key is required.
- When the web toggle is on, generation first runs keyless web search
  (Tavily → Firecrawl → Parallel → Exa → DuckDuckGo, automatic fallback) and
  injects short cited context into the AI prompt. Search failure never blocks
  plan generation.
- Remain a web-based, multi-sport workout generator (swimming, running,
  cycling, rowing, strength, walking, yoga, HIIT, Pilates, triathlon and
  kayaking). Explain Apple platform limits instead of requesting iCloud
  passwords; CloudKit sync stays disabled locally.
