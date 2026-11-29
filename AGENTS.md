# AGENTS.md

SwimPlan is a Node ESM app (Express + React/Vite), despite the `python/` directory name. There is no Python code or Python tooling here. The server needs Node 22+ for built-in `node:sqlite` (`server/src/store.js`); CI uses Node 22, but `.replit` still says `nodejs-20`. There is no lint, formatter, or typecheck config — `npm test` is the only automated check.

## Commands

```bash
npm install && npm --prefix web install   # two separate package trees
npm --prefix web run build               # required before `npm start`: Express serves web/dist
npm start / npm run dev                  # API + built UI on :5000
npm --prefix web run dev                 # Vite :5173; /api proxies to :5000 — run the server too
npm test                                 # node --test server/test/*.test.mjs
node --test server/test/fitFile.test.mjs # single test file
npm run build:static                     # VITE_STATIC=true VITE_BASE=/python/ → web/dist
```

Build order matters: no `web/dist` means `npm start` only shows a diagnostic page. `web/dist` is committed build output (deployed by CI); rebuild it via `npm run build:static` rather than hand-editing.

## Architecture that is not obvious from filenames

- `server/src/index.js` is the only Express entry and API registry. In the browser, `web/src/main.jsx` calls `installStaticBackend()` only when `VITE_STATIC === 'true'`; `web/src/staticBackend.js` shims `window.fetch` to answer the same `/api/*` calls with localStorage/WebCrypto. **Any new API endpoint must be implemented in both files.**
- Sports catalog is `server/src/sports.js` + `server/src/sports/*.js`, with byte-identical copies at `web/src/lib/sports.js` + `web/src/lib/sports/*.js`. Keep both in sync; `sports.test.mjs` enforces 11 sports, 1–6 day splits, and HealthKit/FIT mappings. Six sports (walking, yoga, hiit, pilates, triathlon, kayaking) live in modules; the original five are defined inline. The other `web/src/lib/*` files are browser variants, not copies — do not overwrite them wholesale with server versions.
- Unknown `/api/*` must return JSON (catch-all in `index.js`) and missing `/assets/*` must 404, not fall back to `index.html`; otherwise client `fetch().json()` fails with a `<!doctype` error.
- Storage: `data/forge.sqlite` (WAL, gitignored) holds six collections as JSON blobs plus separate `users`/sessions` tables. `data/forge-data.json` is a committed legacy seed imported only when the workouts table is empty. Use `load()` → mutate → `save()`; `save()` upserts the six collection tables by key (it no longer deletes and reinserts everything), so stale snapshots cannot erase another request's new rows, but concurrent writes to the *same* key are still last-write-wins. Auth tables are never bulk-replaced by `save()`.

## Domain constraints

- Auth is local email/password: scrypt hashes + httpOnly `swimplan_session` cookie. No Clerk, Supabase, or demo identities. `web/src/auth.jsx` deliberately exports `useClerk()`/`useUser()` shims used by `App.jsx` — do not remove them. `.env.example`, `.agents/memory/clerk-session-routing.md`, the watchOS README, and `SUPABASE_JWT_SECRET` are stale leftovers; no source imports `@supabase/supabase-js`.
- AI: server uses the keyless Kilo gateway (`KILO_GATEWAY_URL`, `KILO_MODEL`, `KILO_TIMEOUT_MS`) with SSE progress and a deterministic local planner fallback; static build uses Pollinations → Kilo → local fallback. Web search tries Tavily → Firecrawl → Parallel → Exa → DuckDuckGo; provider URLs are env-overridable and search failure must never block generation. Tests mock all HTTP locally — no keys or network needed.
- `.workout` bytes are reverse-engineered and golden-tested against `fixtures/workout-captures/` (field 9 UUID is masked before compare). `CALIBRATION.md` is authoritative: distance uses `type=3 / field 4 / unit=1`, **not** the published `type=2 / unit=5`. Do not "fix" the encoder to the published schema. `.fit` uses the official Garmin SDK and is not a direct import into Apple's Workout app.
- `watchos/ForgeWatch/` is an optional native watchOS app; the `/watch/<code>` web view works without it. CloudKit sync is disabled locally — never request iCloud passwords. Static share URLs embed the plan in `?d=` so another device can open them without a backend.
- CI (`.github/workflows/deploy.yml`) builds on every push to `main` with `VITE_BASE=/python/`, publishes `gh-pages`, and deploys Pages; the deploy job is `continue-on-error`, so a red deploy does not mean the site is missing.
