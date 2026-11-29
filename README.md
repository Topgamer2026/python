# SwimPlan (local edition + GitHub Pages build)

Chat-style, multi-sport workout planner. Pick a sport when the app opens —
Swimming, Running, Cycling, Rowing, Strength, Walking, Yoga, HIIT, Pilates,
Triathlon or Kayaking — describe the workout in plain language, review the plan
in the conversation, and download an individual Apple `.workout` file (or a
Garmin FIT file) for each session. Every sport is fully supported: it has its
own session splits, warm-up/cool-down, interval library, HealthKit activity and
file-export mapping.

Before building anything, SwimPlan checks that your prompt fits the sport you
picked. If it sounds like a different sport, it explains why and offers a
one-tap sport switch plus rewritten prompts based on what you asked for. If it
fits, generation starts straight away.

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
  If the gateway is unreachable, the built-in deterministic multi-sport planner takes over.
- **Web search:** keyless live search (Tavily → Firecrawl → Parallel → Exa →
  DuckDuckGo) with automatic fallback. Enabled by default in the chat via the
  🌐 Web toggle; results are injected as short, cited context into the AI prompt.
  A failed search never blocks workout generation.
- **Apple Watch / iCloud:** CloudKit sync is disabled locally; sharing codes and
  `.workout` / `.fit` downloads work entirely from the local server.
- **Appearance:** light by default, with an optional dark mode. Toggle it with
  the 🌙/☀️ button in the top bar or under **Settings → Appearance**; the choice
  is remembered in that browser and also updates the browser theme color.

## Sports

| Sport | Sessions it can build |
| --- | --- |
| 🏊 Swimming | Technique, aerobic, kick/pull, tempo and interval swims (calibrated swim exercise DB) |
| 🏃 Running | Easy runs, tempo runs, 400m repeats, hills, strides, long runs |
| 🚴 Cycling | Zone 2 rides, tempo, 4-minute intervals, climbs, sprints |
| 🚣 Rowing | Steady state, 500m/1000m repeats, pyramids, sprints |
| 🏋️ Strength | Full-body / upper / lower splits, lifts and core work |
| 🚶 Walking | Easy walks, brisk intervals, hill repeats, long hikes |
| 🧘 Yoga | Mobility flows, alignment drills, balance, breathwork |
| ⚡ HIIT | Tabata, sprint intervals, circuits, kettlebell and core work |
| 🤸 Pilates | Core strength, control, alignment and mobility flows |
| 🏅 Triathlon | Swim-bike-run bricks, transitions and race preparation |
| 🛶 Kayaking | Paddling intervals, technique and endurance on the water |

The catalog lives in `server/src/sports.js` with one module per extra sport in
`server/src/sports/`. The browser bundle uses identical copies in
`web/src/lib/`. Both the live server and the static build expose
`GET /api/sports` and `POST /api/sports/validate { prompt, sport }`.

## Run it locally (full stack)

```bash
npm install
npm --prefix web install
npm --prefix web run build
npm start
```

Open `http://localhost:5000`, create an account, describe a workout, and download
the workout file from the generated chat response.

## Build / deploy the static edition

```bash
npm --prefix web install
npm run build:static
# output: web/dist  (deploy this folder to any static host)
```

`npm run build:static` sets `VITE_STATIC=true` (installs the fetch shim that
replaces the backend) and `VITE_BASE=/python/` (the Vite base path for a project
Pages site; override `VITE_BASE` when deploying elsewhere). The build also
writes `404.html` (deep-link fallback for `/watch/<code>`) and `.nojekyll`.

Deployment is automated by `.github/workflows/deploy.yml`: every push to
`main` installs deps, builds with those flags, publishes the built files to the
`gh-pages` branch and releases them with `actions/deploy-pages` (Pages source:
**GitHub Actions**). The live site is
**https://topgamer2026.github.io/python/**

Storage caveat: on the static build, accounts and plans are per-browser
(`localStorage`), not synced across devices. An account created on
`localhost:5000` (SQLite) will **not** work on the github.io site, and vice
versa — register a separate account on each. Share URLs are self-contained so
the Watch view still works cross-device.

## Sharing a workout

Under a generated plan, tap **🔗 Share workout** to get a public `/s/<code>`
link. Open it to read every session (and download `.workout` / `.fit` files)
without an account. Signed-in visitors can star it and post comments attributed
to their account; stars are a simple toggle, so tapping again removes yours.
The share code is the same unguessable code used by the Watch web view.

On the full-stack server, comments and stars are shared by everyone through
SQLite. On the static build the plan itself travels in the URL (`?d=`), so it
can be opened on another device, but comments and stars stay in that browser's
localStorage.

AI on the static build uses **JarvisClaw's keyless, CORS-enabled text API**
(`https://api.jarvisclaw.ai/v1/chat/completions`, model `auto/free`), with
Pollinations and the Kilo Gateway as additional keyless providers and the
deterministic planner as the final offline fallback. JarvisClaw streams
OpenAI-compatible SSE exactly like the server's AI path, so token-by-token
progress and the Stop button keep working.
The local full-stack server still uses the Kilo Gateway directly. Keyless web
search providers (Tavily, Firecrawl, Exa, …) also allow browser CORS on Pages.

Assistant replies can include `<image-generate prompt="...">` or an inline
`<svg>...</svg>` after the JSON plan. The agent strips those directives before
parsing the plan and the chat renders them: images come from Pollinations'
keyless image endpoint (`https://image.pollinations.ai/prompt/...`), while SVGs
are reduced to a safe, shapes-only subset before being drawn inline.

## API

- `GET /api/sports` → the selectable sports catalog
- `POST /api/sports/validate` `{ prompt, sport }` → `{ ok }` or
  `{ ok: false, reason, detectedSport, choices }` (switch + rewritten prompts).
  Requires a session on the full-stack server; public in the static build.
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
- `POST /api/shares` `{ workoutId }` (requires session) → `{ code, url, watchUrl }`;
  `url` is a public `/s/<code>` link. Tap **Share workout** under a generated plan.
- `GET /api/shares/:code` (public) → `{ workout, owner, comments, stars, starredByMe }`
- `POST /api/shares/:code/comments` `{ text }` (requires session) → account-attributed comment
- `POST /api/shares/:code/star` (requires session) → toggles that account's star,
  returning `{ starred, stars }`
- `POST /api/workout-file` `{ session }` → experimental Apple `.workout` bytes
- `POST /api/workout-fit` `{ session, poolLength? }` → Garmin FIT workout; the
  sport is derived from the session (not a fixed swim workout)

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
