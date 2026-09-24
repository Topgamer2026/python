# Forge Watch — standalone watchOS app (no iPhone needed)

This Watch app works **independently**: WiFi/cellular directly on the Watch, no iPhone relay.

## Sync paths (first one to arrive wins)

| Path | How | Needs iPhone? | Needs |
|------|-----|---------------|-------|
| A — iCloud CloudKit | Backend writes `ForgeWorkout` records to your private CloudKit DB (`iCloud.com.forge.workouts`). Watch subscribes via `CKQuerySubscription`. | No | Same Apple ID on Watch + backend `CLOUDKIT_*` keys |
| B — Direct HTTPS | Watch polls `GET /api/watch/pending` with `x-watch-device-id` over Watch WiFi/cellular. | No | Pairing code once |

## Pairing (replaces Google/Microsoft OAuth on the tiny screen)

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
- `ContentView.swift` — SwiftUI list/detail/pair UI
