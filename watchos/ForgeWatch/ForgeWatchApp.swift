// Forge Watch — standalone watchOS app (NO iPhone required at runtime).
// Runs independently over Watch WiFi/cellular:
//   Path A (iCloud): CloudKit private DB subscription on recordType "ForgeWorkout"
//   Path B (direct): HTTPS polling of backend /api/watch/pending with x-watch-device-id
//   Path C (share code): GET /api/share/<CODE> — same 6-character code the web
//     "Send to Watch" panel shows; no sign-in, no pairing.
// All paths work without a paired iPhone. Pair once with a 6-digit code from the web app
// (you signed in there with Google/Apple), or just type a share code.
//
// OPTIONAL — inside Apple's Workout app (WorkoutKit, watchOS 11+):
//   SessionDetail -> "Add to Workout app" converts the session into a WorkoutKit
//   CustomWorkout (.swimming) and opens it in the Workout app, which prompts for
//   pool length and auto-converts distances (WWDC24 session 10084). This is the
//   ONLY Apple-supported route into the Workout app — it cannot work from the
//   website alone, which is why this native app exists as an opt-in extra.
//   The web view (/watch/<code>) remains the no-install default.
//
// Xcode setup (on a Mac, one time):
//  1. Xcode 16+ -> New Project -> watchOS -> App -> name "ForgeWatch", language Swift, SwiftUI.
//  2. Replace generated files with the files in this folder.
//  3. Signing & Capabilities: team (free Apple ID works for own-device sideload),
//     + iCloud (CloudKit, container iCloud.com.forge.workouts),
//     + HealthKit, + Background Modes (Remote notifications), + Push Notifications.
//  4. Set FORGE_BACKEND_BASE to your deployed backend URL (https://...) in WorkoutStore.swift.
//  5. Deployment target watchOS 11+ recommended (WorkoutKit swim sync needs it).
//  6. Build & run on a real Watch (WiFi/cellular ON). No iPhone needed at runtime
//     (install itself goes through Xcode / TestFlight).

import SwiftUI

@main
struct ForgeWatchApp: App {
    @StateObject private var store = WorkoutStore()
    var body: some Scene {
        WindowGroup {
            ContentView().environmentObject(store)
        }
    }
}
