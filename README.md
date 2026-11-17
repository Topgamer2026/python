# SwimPlan — web-only swimming workouts

SwimPlan creates swimming-only plans in a browser. It does not require a
companion Watch app, laptop pairing, Bluetooth setup, or an iCloud password.

## What it does

- **Swimming-only generator**: plain-English requests become pool swim sessions
  with technique drills, distances, rest, warm-up, and cool-down.
- **Apple Workout-friendly output**: copy the generated intervals and enter them
  in the preinstalled Apple Workout app under **Pool Swim → Custom**.
- **Computer → Watch, no phone needed**: on your computer tap **Get Watch
  link + code**, then on your Apple Watch (WiFi/cellular ON, iPhone can stay
  home) open the link or type the code at `/watch`. Big-text web view, no
  companion app, no Bluetooth pairing, no iCloud password.
- **Google or Apple sign-in**: Replit-managed Clerk handles browser sessions.
  Demo-email mode remains available for local testing. The Watch itself needs
  no sign-in — the 6-character share code is enough.

Apple does not provide a web or iCloud import into its built-in Workout app.
Automatic import requires a native app using Apple's WorkoutKit framework, so
SwimPlan intentionally uses the no-app, copy-and-enter workflow.

## Optional: plan inside the Workout app itself (native, WorkoutKit)

You asked, and it is possible — with one condition Apple sets: a tiny native
app must be installed on the Watch. `watchos/ForgeWatch` now includes it:
`SwimWorkoutKit.swift` converts a session into a WorkoutKit pool-swim
`CustomWorkout` (`.poolSwimDistanceWithTime` goals, WWDC24 session 10084) and
**Add to Workout app** opens it in Apple's Workout, which prompts for pool
length and auto-converts distances.

- Web-only remains the default; nothing here is required.
- One-time install: Mac + Xcode 16+, watchOS 11+, Apple ID signing
  (free sideloading works, ~7-day provisioning; paid account for TestFlight).
- Runtime (sync, open in Workout, swim): Watch WiFi/cellular only, no iPhone.
- Details: `watchos/ForgeWatch/README.md`.

## Run it

```bash
npm install
npm --prefix web install
npm --prefix web run build
npm start
```

Open `http://localhost:5000`, sign in or use demo mode, describe the swim, then
copy the generated intervals into Apple Workout — or tap **Get Watch link +
code** and open `/watch/<CODE>` on your Apple Watch over WiFi/cellular.

## API

- `POST /api/agent/generate` `{ prompt, profile }` → swimming workout
- `GET /api/workouts` → saved swimming plans for the signed-in user
- `POST /api/workouts/:id/share` (computer, signed in) → `{ code, url }` for the Watch
- `GET /api/share/:code` (public, no sign-in — the Watch browser uses this)
- `GET /api/share/:code/download.workout?day=N` (public) → Apple `.workout` file bytes (**experimental**)
- `POST /api/workout-file` `{ session }` (signed in) → `.workout` bytes for hand-edited builder sessions
- `GET /api/share/:code/download.fit?day=N&pool=25` (public) → Garmin `.fit` swim workout (official SDK, `sport=swimming/subSport=lapSwimming`)
- `POST /api/workout-fit` `{ session, poolLength? }` (signed in) → `.fit` bytes for hand-edited builder sessions
- `GET /api/share/:code/download.json?day=N` (public) → plan or single-day session JSON as a file download
- `GET`/`POST` `/api/templates`, `DELETE /api/templates/:id` (signed in) → builder blueprints

## Downloadable .workout files (experimental)

The builder card under each plan lets you fine-tune intervals, save named
templates, and download a per-day Apple `.workout` file: AirDrop it to your
iPhone → tap → Fitness → **Add** → it appears in the Watch Workout app under
Pool Swim. No developer account or installed app is needed to *use* the file.
The format is community reverse-engineered (byte-verified against real captures
in `fixtures/workout-captures/`), carries no Apple compatibility guarantee, and
is labeled experimental in the UI — the `/watch` web view remains the
guaranteed no-install fallback.

## Downloadable .fit files (Garmin + indirect Apple Watch)

The same builder also downloads a per-day Garmin `.fit` swim workout, encoded
with the official `@garmin/fitsdk` (`sport=swimming`, `subSport=lapSwimming`,
pool length embedded, `8 × 50m` → work + rest + repeat steps). Yards pools are
supported: pick **25yd (SCY)** in the builder (encoded as 22.86 m + statute
display unit) and you can type intervals as `8 × 50yd` — they are stored as
meters on the wire, which is what FIT requires:

- Direct import: Garmin watches, Garmin Connect, Intervals.icu, TrainingPeaks,
  Final Surge.
- Apple Watch: **only indirectly** — import the `.fit` in WorkOutDoors,
  HealthFit, Watchletic, or in TrainingPeaks / Final Surge / Intervals.icu,
  which then sync the structured swim to the Apple Workout app. Apple provides
  **no direct `.fit` import** into its built-in Workout app, so a `.fit` file
  alone never appears in Workout → Pool Swim. For the direct Apple path use the
  `.workout` file above or the optional WorkoutKit Watch app.

## Credits

- FIT encoding: official Garmin FIT SDK
  [`@garmin/fitsdk`](https://www.npmjs.com/package/@garmin/fitsdk) (FIT Protocol
  License); swim mapping (`swimming/lapSwimming`, distance/time/repeat steps)
  is our own.
- Workout-file byte format: reverse-engineered schema documented by
  [matjic/ios-workout-generator](https://github.com/matjic/ios-workout-generator)
  (Apache-2.0); swim encoding calibrated against real captured files.
- Download-and-import flow inspired by [Workflow](https://code-canvas-complete-production.up.railway.app),
  an app powered by Code Canvas Complete.