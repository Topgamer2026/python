# Forge ⚡ — AI workout agent → standalone Apple Watch (no iPhone needed)

Own-built agent. Google + Apple auth. iCloud sync.

## What you got

- **Own swimming agent** (`server/src/agent.js`): parses plain English ("3x swim, freestyle, 30min") → swim split, drill/interval picks from the local pool database, distance/rest dosing, kcal estimate, and HealthKit swimming mapping. No OpenAI key needed.
- **Auth — Google**: Replit-managed Clerk handles browser sign-in and sessions automatically. Demo-email mode remains available for local testing.
- **Push to Watch without a phone**: standalone watchOS app (`watchos/ForgeWatch/`) with two phone-independent paths:
  - **A · iCloud CloudKit**: records in `ForgeWorkout` private DB, same Apple ID. Needs `CLOUDKIT_*` on backend.
  - **B · Direct HTTPS**: Watch polls `GET /api/watch/pending` over Watch WiFi/cellular with a pairing code. Works out of the box, no Apple keys.
- **Web UI** (`web/`): login → agent chat → push → pairing code.

## Run it

```bash
npm install
npm --prefix web install
npm --prefix web run build   # builds web/dist (backend serves it on :5000)
npm start                    # backend + web on http://localhost:5000
# dev frontend only: npm --prefix web run dev  (proxies /api to :5000)
```

Open `http://localhost:5000`, use demo email → generate → push → `/api/meta` shows status.

## Google and Apple login

Google sign-in is provided by Replit-managed Clerk. Apple sign-in is the correct iCloud-account equivalent; it uses Sign in with Apple, not an iCloud password. No Supabase account or OAuth keys are required in the project. Use the managed sign-in screen and enable Apple in the Replit Auth pane if Apple is not shown.

## iCloud direct push (optional)

Apple Developer → Identifiers → CloudKit container `iCloud.com.forge.workouts` → Server-to-Server key → put key ID + `.p8` into `.env`. Without this, Path B (direct polling) already syncs with no iPhone.

## Watch install (needs a Mac + Xcode once)

See `watchos/ForgeWatch/README.md`. Set `FORGE_BACKEND_BASE` to your public backend URL, enable iCloud/HealthKit/Push capabilities, run on your Watch. After that the Watch is independent — leave the phone at home.

## API quick ref

- `POST /api/agent/generate` { prompt, profile } → workout
- `POST /api/workouts/:id/push` → queue for Watch (CloudKit + direct)
- `POST /api/pairing/create` → 6-digit code (web, authed)
- `POST /api/pairing/claim` { code, watchDeviceId } → pairs Watch
- `GET /api/watch/pending` (header `x-watch-device-id`) → pushed workouts
- `POST /api/watch/complete` → log from Watch/HealthKit
