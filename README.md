# SwimPlan (local edition + GitHub Pages build)

Chat-style swimming workout planner. Ask for a pool workout in plain language,
review the plan in the conversation, and download an individual Apple
`.workout` file (or a Garmin FIT file) for each session.

Two ways to run the exact same app:

- **Local / full stack** — Express + SQLite server (`npm start`), with the Vite
  dev server proxying `/api`. All data lives in `data/forge.sqlite`.
- **GitHub Pages / static** — a build-time flag swaps in an in-browser backend
  (`web/src/staticBackend.js`) that answers the same `/api/*` requests using
  `localStorage` and Web Crypto. No server is needed, and **no feature is
  removed**: accounts, AI + keyless web search, saved plans, clones, templates,
  share codes / Watch view, `.workout` + `.fit` + JSON downloads, pairing and
  completion history all still work. Share links carry the plan in the URL so
  the Watch (a different device) can open them without a backend.

Live site: **https://topgamer2026.github.io/python/**

Everything else runs locally except the optional keyless AI gateway:

- **Accounts:** real email + password accounts in SQLite (`data/forge.sqlite`),
  scrypt password hashes, httpOnly session cookies. No demo mode, no Clerk.
- **Data:** workouts, shares, templates, pairing codes, devices and completions
  all live in SQLite. The old JSON file is imported automatically on first run.
- **AI:** Kilo Gateway free lane (`kilo-auto/free`, no API key required). Replies
  stream token-by-token to the chat (SSE), with live progress and a Stop button.
  If the gateway is unreachable, the built-in deterministic swim planner takes over.
- **Web search:** keyless live search (Tavily → Firecrawl → Parallel → Exa →
  DuckDuckGo) with automatic fallback. Enabled by default in the chat via the
  🌐 Web toggle; results are injected as short, cited context into the AI prompt.
  A failed search never blocks workout generation.
- **Apple Watch / iCloud:** CloudKit sync is disabled locally; sharing codes and
  `.workout` / `.fit` downloads work entirely from the local server.

## Run it locally (full stack)

```bash
npm install
npm --prefix web install
npm --prefix web run build
npm start
```

Open `http://localhost:5000`, create an account, describe a swim, and download
the workout file from the generated chat response.

## Build / deploy the static edition

```bash
npm --prefix web install
VITE_STATIC=true VITE_BASE=/python/ npm --prefix web run build
# output: web/dist  (deploy this folder to any static host)
```

`VITE_STATIC=true` installs the fetch shim that replaces the backend;
`VITE_BASE` sets the Vite base path for a project Pages site. The build also
writes `404.html` (deep-link fallback for `/watch/<code>`) and `.nojekyll`.

Deployment is automated by `.github/workflows/deploy.yml`: every push to
`main` installs deps, builds with those flags, publishes the built files to the
`gh-pages` branch and also attempts an `actions/deploy-pages` release. The
site is therefore ready for either Pages source:

- **Deploy from a branch** → select `gh-pages` / `(root)` (no further work).
- **GitHub Actions** → select that source and the deploy job will publish
  directly.

> Enabling GitHub Pages in **Settings → Pages** requires an account token with
> Pages/repository-admin permission. The Codespaces token used during setup
> does not have that permission, so this one settings click must be done by a
> user with full access: https://github.com/Topgamer2026/python/settings/pages
> Once enabled, the URL is https://topgamer2026.github.io/python/

Storage caveat: on the static build, accounts and plans are per-browser
(`localStorage`), not synced across devices. Share URLs are self-contained so
the Watch view still works cross-device. The deterministic planner always works
offline; the keyless AI and web search providers depend on their own CORS
policies and gracefully fall back when a browser blocks them.

## API

- `POST /api/auth/register` `{ email, password, name? }`
- `POST /api/auth/login` `{ email, password }`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `POST /api/agent/generate` `{ prompt, profile, useWebSearch? }` (requires session) → `{ workout, source }`
- `POST /api/agent/generate/stream` `{ prompt, profile, useWebSearch? }` (requires session) → SSE
  stream of `status`, `search` (provider + source count), `delta` (with partial
  session titles), `fallback`, `result` (`{ workout, source, webSearch, owner }`)
  and `error` events. The browser falls back to the non-streaming endpoint
  automatically when connected to an older server.
- `POST /api/web-search` `{ query, maxResults? }` (requires session) →
  `{ results, provider, attempts }` from the first keyless provider that works.
- `GET /api/workouts` → saved plans for the signed-in user
- `POST /api/workout-file` `{ session }` → experimental Apple `.workout` bytes
- `POST /api/workout-fit` `{ session, poolLength? }` → Garmin FIT swim workout

## Keyless web search

`server/src/webSearch.js` tries providers in order and uses the first one that
returns results:

| Provider | Keyless method |
| --- | --- |
| Tavily | `POST api.tavily.com/search` with `X-Tavily-Access-Mode: keyless` |
| Firecrawl | `POST api.firecrawl.dev/v2/search` with no `Authorization` header |
| Parallel | `https://mcp.parallel.ai/mcp` → `web_search` tool |
| Exa | `https://mcp.exa.ai/mcp` → `web_search_exa` tool |
| DuckDuckGo | `lite` / `html` result pages, scraped without a key |

Rate-limited providers get one short retry, then the chain moves on; all
attempts are returned in `attempts` and logged. Keyless limits are shared by
IP, so a provider can fail at any moment without breaking generation. Optional
keys (`TAVILY_API_KEY`, `FIRECRAWL_API_KEY`, `PARALLEL_API_KEY`, `EXA_API_KEY`)
move a provider to its keyed tier. MCP and endpoint URLs can be overridden with
`PARALLEL_MCP_URL`, `EXA_MCP_URL`, `TAVILY_URL`, `FIRECRAWL_URL`, `DDG_LITE_URL`,
`DDG_HTML_URL` for local testing.

## Format credits

The `.workout` byte format follows a community reverse-engineered schema and is
calibrated against real captured swim files in `fixtures/workout-captures/`.
