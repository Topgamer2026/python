import SwiftUI

struct ContentView: View {
    @EnvironmentObject var store: WorkoutStore
    @State private var showPair = false

    var body: some View {
        NavigationStack {
            List {
                Section("Status") {
                    Text(store.status).font(.footnote)
                    if let email = store.pairedEmail {
                        Text(email).font(.caption2).foregroundStyle(.secondary)
                    }
                    Button("Sync now (WiFi/cellular)") {
                        store.pollBackend()
                        store.fetchFromCloudKit()
                        store.fetchCompletionsFromCloudKit()
                    }
                }
                Section("Done ☁️ (iCloud)") {
                    if store.completions.isEmpty {
                        Text("Nothing logged yet. Finish a session — it saves to iCloud.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(store.completions.prefix(5)) { c in
                        VStack(alignment: .leading) {
                            Text(c.title.isEmpty ? c.workoutId : c.title).font(.headline)
                            Text("\(Int(c.durationMin)) min · \(c.completedAt, style: .date)")
                                .font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                Section("Workouts on this Watch") {
                    if store.sessions.isEmpty {
                        Text("No workouts yet. Generate + Push on the web, then Sync.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(store.sessions) { s in
                        NavigationLink {
                            SessionDetail(session: s)
                        } label: {
                            VStack(alignment: .leading) {
                                Text("Day \(s.day) · \(s.title)").font(.headline)
                                Text("\(s.estimatedMin) min · ~\(s.estimatedKcal) kcal · \(s.hkActivityType)")
                                    .font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section("Pairing") {
                    Button(store.pairedEmail == nil ? "Pair with code" : "Re-pair") { showPair = true }
                }
            }
            .navigationTitle("Forge ⚡")
            .sheet(isPresented: $showPair) { PairView() }
            .task {
                store.pollBackend()
                store.fetchCompletionsFromCloudKit()
            }
        }
    }
}

struct PairView: View {
    @EnvironmentObject var store: WorkoutStore
    @Environment(\.dismiss) var dismiss
    var body: some View {
        VStack(spacing: 12) {
            Text("Enter 6-digit code").font(.headline)
            Text("Web app → Generate pairing code (signed in with Google/Apple). Watch needs only WiFi/cellular — no iPhone.")
                .font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
            TextField("123456", text: $store.pairingCode)
            #if os(watchOS)
            .multilineTextAlignment(.center)
            #endif
            Button("Pair Watch") {
                Task {
                    if await store.claimPairing() {
                        dismiss()
                    }
                }
            }.buttonStyle(.borderedProminent)
            Text(store.status).font(.caption2)
        }.padding()
    }
}

struct SessionDetail: View {
    @EnvironmentObject var store: WorkoutStore
    var session: WorkoutSession
    @State private var done = false
    @State private var sentToWorkout = false
    @State private var workoutAppMessage = ""
    var body: some View {
        List {
            Section("Plan") {
                Text("Warmup: \(session.warmup)").font(.caption2)
                ForEach(session.blocks) { b in
                    VStack(alignment: .leading) {
                        Text(b.name).font(.headline)
                        Text("\(b.sets) × \(b.reps) · rest \(b.restSec)s").font(.caption2)
                        if let n = b.note { Text(n).font(.caption2).foregroundStyle(.secondary) }
                    }
                }
                Text("Cooldown: \(session.cooldown)").font(.caption2)
            }
            Section("Workout app") {
                if #available(watchOS 11.0, *) {
                    Button(sentToWorkout ? "In Workout app ✅" : "Add to Workout app") {
                        Task { await sendToWorkoutApp() }
                    }.buttonStyle(.borderedProminent).disabled(sentToWorkout)
                    if !workoutAppMessage.isEmpty {
                        Text(workoutAppMessage).font(.caption2).foregroundStyle(.secondary)
                    }
                    Text("Opens this swim in Apple's Workout (you'll set pool length there). Needs this Watch app installed — one-time setup, see README.")
                        .font(.caption2).foregroundStyle(.secondary)
                } else {
                    Text("Adding swims to the Workout app needs watchOS 11+. Update the Watch, or use the web view (/watch) instead.")
                        .font(.caption2).foregroundStyle(.secondary)
                }
            }
            Section("Done") {
                Button(done ? "Saved to iCloud ✅" : "Finish — save to iCloud") {
                    Task {
                        await store.requestHealthAuth()
                        await store.complete(session: session, minutes: Double(session.estimatedMin))
                        done = true
                    }
                }.buttonStyle(.borderedProminent).disabled(done)
            }
        }.navigationTitle(session.title)
    }

    @available(watchOS 11.0, *)
    private func sendToWorkoutApp() async {
        do {
            let plan = try SwimWorkoutKit.plan(for: session)
            try await plan.openInWorkoutApp()
            sentToWorkout = true
            workoutAppMessage = "Opened in Workout ✅ — set pool length and swim."
        } catch {
            workoutAppMessage = "Couldn't open in Workout: \(error.localizedDescription)"
        }
    }
}
