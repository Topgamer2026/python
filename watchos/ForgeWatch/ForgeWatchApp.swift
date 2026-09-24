// Forge Watch — standalone watchOS app (NO iPhone required).
// Runs independently over Watch WiFi/cellular:
//   Path A (iCloud): CloudKit private DB subscription on recordType "ForgeWorkout"
//   Path B (direct): HTTPS polling of backend /api/watch/pending with x-watch-device-id
// Both paths work without a paired iPhone. Pair once with a 6-digit code from the web app
// (you signed in there with Google/Microsoft).
//
// Xcode setup (on a Mac):
//  1. Xcode -> New Project -> watchOS -> App -> name "ForgeWatch", language Swift, SwiftUI.
//  2. Replace generated files with the files in this folder.
//  3. Signing & Capabilities: + iCloud (CloudKit, container iCloud.com.forge.workouts),
//     + HealthKit, + Background Modes (Remote notifications), + Push Notifications.
//  4. Set FORGE_BACKEND_BASE to your deployed backend URL (https://...).
//  5. Build & run on a real Watch (WiFi/cellular ON). No iPhone needed at runtime.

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
