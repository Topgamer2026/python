# Forge Watch — standalone watchOS app (no iPhone needed at runtime)

This Watch app works **independently**: WiFi/cellular directly on the Watch, no iPhone relay.
Installing it is **optional** — the website's `/watch/<code>` web view works with
nothing installed. Install this app only if you want the plan **inside Apple's
preinstalled Workout app** (startable workout with live intervals), which Apple
only allows via the native WorkoutKit framework — no website can do that part.

## Getting a swim INTO Apple's Workout app (the part you asked about)

1. Install this app on your Watch (one-time setup, see below — Mac + Xcode 16+,
   or TestFlight; watchOS 11+ required).
2. Get sessions onto it: pair once with the web pairing code, or type a web
   share code — all over Watch WiFi/cellular, no iPhone.
3. Open a session → **Add to Workout app**. The app converts it to a WorkoutKit
   `CustomWorkout` (`.swimming`, distance-with-time goals per WWDC24 session 10084)
   and hands it to the Workout app, which prompts for pool length and
   auto-converts distances. Start it there and swim.

## Sync paths (first one to arrive wins)

| Path | How | Needs iPhone? | Needs |
|------|-----|---------------|-------|
| A — iCloud CloudKit | Backend writes `ForgeWorkout` records to your private CloudKit DB (`iCloud.com.forge.workouts`). Watch subscribes via `CKQuerySubscription`. | No | Same Apple ID on Watch + backend `CLOUDKIT_*` keys |
| B — Direct HTTPS | Watch polls `GET /api/watch/pending` with `x-watch-device-id` over Watch WiFi/cellular. | No | Pairing code once |
| C — Share code | Watch fetches `GET /api/share/<CODE>` — the same 6-character code from the web "Send to Watch" panel. Public, no sign-in. | No | The code from your computer |

## One-time install (only needed for the Workout-app path)

- Mac with **Xcode 16+**, Apple Watch on **watchOS 11+**.
- Signing: your Apple ID as the team works for sideloading to your own Watch
  (free provisioning expires ~7 days, reinstall to renew); a paid Developer
  account ($99/yr) enables TestFlight/App Store distribution.
- The install step goes through Xcode/TestFlight (a paired iPhone is the usual
  route); **at runtime — syncing, opening in Workout, swimming — no iPhone
  is needed**, Watch WiFi/cellular is enough.

## Pairing (replaces Google/Apple OAuth on the tiny screen)

1. On the web: sign in with managed Google → **Generate Watch pairing code**.
2. On the Watch: **Pair with code** → type 6 digits.
3. Watch stores `deviceId ↔ user` binding on the backend. All future polls use that header.

The current Watch build is configured to use the public Forge backend URL. If you move
the app to a different deployment, update `FORGE_BACKEND_BASE` in `WorkoutStore.swift`
and reinstall the Watch app.

## When done — always via iCloud ☁️

Tapping **Finish — save to iCloud** runs, in order:

1. **HealthKit**: saves a real `HKWorkout` with the agent-mapped `HKWorkoutActivityType`
   (strength / HIIT / running / cycling / flexibility / core…).
2. **iCloud**: writes a `ForgeCompletion` record (`workoutId, dayIndex, title,
   durationMin, completedAt`) straight into your **private** CloudKit DB
   (`iCloud.com.forge.workouts`). This happens **on the Watch with your own
   iCloud identity** over Watch WiFi/cellular — a backend server key could never
   write to your private DB, which is exactly why the Watch writes it itself.
   No iPhone involved.
3. **Backend mirror**: POSTs the same completion to `/api/watch/complete`
   (paired `x-watch-device-id` required) so the web history (`GET
   /api/completions`, section 4) matches iCloud. If the network is down, the
   iCloud record is still safe and the mirror retries on next sync.

The **Done ☁️** section lists completions read back from iCloud.

## Files

- `ForgeWatchApp.swift` — entry
- `WorkoutStore.swift` — CloudKit + backend polling + HealthKit (set `FORGE_BACKEND_BASE`)
- `SwimWorkoutKit.swift` — SwimPlan session → WorkoutKit pool-swim `CustomWorkout` → `WorkoutPlan.openInWorkoutApp()` (watchOS 11+; this is the only supported route into Apple's Workout app)
- `ContentView.swift` — SwiftUI list/detail/pair UI (+ "Add to Workout app" button)
