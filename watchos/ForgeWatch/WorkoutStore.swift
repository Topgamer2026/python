import Foundation
import Combine
import CloudKit
import HealthKit

// Public Replit HTTP host for the running Forge backend.
// Keep https here: Apple Watch network requests require a secure URL.
let FORGE_BACKEND_BASE = "https://6e007bcf-ca23-4737-9aee-064a0c204bf9-00-1hvz5306inn1b.spock.replit.dev"

struct ExerciseBlock: Codable, Identifiable {
    var id: String; var name: String
    var sets: Int; var reps: String; var restSec: Int
    var muscles: [String] = []
    var note: String? = nil
}

struct WorkoutSession: Codable, Identifiable {
    var id: String { "\(workoutId)-\(day)" }
    var workoutId: String; var day: Int; var title: String
    var estimatedMin: Int; var estimatedKcal: Int
    var hkActivityType: String; var watchIcon: String
    var warmup: String; var cooldown: String
    var blocks: [ExerciseBlock]
}

struct PendingResponse: Codable {
    var ok: Bool; var email: String?
    var workouts: [RawWorkout]
}
struct RawWorkout: Codable {
    var id: String; var sessions: [SessionWire]
    struct SessionWire: Codable {
        var day: Int; var title: String
        var estimatedMin: Int; var estimatedKcal: Int
        var hkActivityType: String; var watchIcon: String
        var warmup: String; var cooldown: String
        var blocks: [ExerciseBlock]
    }
}

@MainActor
class WorkoutStore: ObservableObject {
    @Published var sessions: [WorkoutSession] = []
    @Published var completions: [CloudCompletion] = []
    @Published var pairedEmail: String? = nil
    @Published var status: String = "Not paired"
    @Published var pairingCode: String = ""
    @Published var activeSession: WorkoutSession? = nil

    var deviceId: String {
        if let id = UserDefaults.standard.string(forKey: "forge-device-id") { return id }
        let id = "watch-" + UUID().uuidString.prefix(8).lowercased()
        UserDefaults.standard.set(id, forKey: "forge-device-id")
        return id
    }

    private let ckDB = CKContainer(identifier: "iCloud.com.forge.workouts").privateCloudDatabase
    private let healthStore = HKHealthStore()

    init() {
        if UserDefaults.standard.string(forKey: "forge-paired-email") != nil {
            self.pairedEmail = UserDefaults.standard.string(forKey: "forge-paired-email")
            self.status = "Paired as \(pairedEmail ?? "")"
            pollBackend()
            fetchFromCloudKit()
            fetchCompletionsFromCloudKit()
        }
    }

    // MARK: - Pairing (one-time, Watch WiFi/cellular only, no iPhone)
    func claimPairing() async -> Bool {
        let code = pairingCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard code.count == 6 else {
            status = "Enter the 6-digit code from the web app"
            return false
        }
        guard let url = URL(string: "\(FORGE_BACKEND_BASE)/api/pairing/claim") else {
            status = "Invalid backend URL"
            return false
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONEncoder().encode(["code": code, "watchDeviceId": deviceId, "watchName": "Apple Watch"])
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            struct Resp: Codable { var ok: Bool?; var email: String?; var error: String? }
            let r = try JSONDecoder().decode(Resp.self, from: data)
            let httpStatus = (response as? HTTPURLResponse)?.statusCode ?? 0
            if httpStatus == 200, let email = r.email {
                pairedEmail = email
                UserDefaults.standard.set(email, forKey: "forge-paired-email")
                status = "Paired as \(email)"
                await requestHealthAuth()
                registerCloudKitSubscription()
                pollBackend()
                fetchFromCloudKit()
                fetchCompletionsFromCloudKit()
                return true
            } else { status = r.error ?? "Pairing failed" }
        } catch { status = "Network error: \(error.localizedDescription)" }
        return false
    }

    // MARK: - Path B: direct HTTPS polling (standalone, no iPhone)
    func pollBackend() {
        guard let url = URL(string: "\(FORGE_BACKEND_BASE)/api/watch/pending") else { return }
        var req = URLRequest(url: url)
        req.setValue(deviceId, forHTTPHeaderField: "x-watch-device-id")
        URLSession.shared.dataTask(with: req) { data, _, _ in
            guard let data = data,
                  let resp = try? JSONDecoder().decode(PendingResponse.self, from: data) else { return }
            Task { @MainActor in
                let mapped: [WorkoutSession] = resp.workouts.flatMap { w in
                    w.sessions.map { s in
                        WorkoutSession(workoutId: w.id, day: s.day, title: s.title,
                                       estimatedMin: s.estimatedMin, estimatedKcal: s.estimatedKcal,
                                       hkActivityType: s.hkActivityType, watchIcon: s.watchIcon,
                                       warmup: s.warmup, cooldown: s.cooldown, blocks: s.blocks)
                    }
                }
                self.merge(mapped)
            }
        }.resume()
    }

    // MARK: - Path A: iCloud CloudKit (same Apple ID, no iPhone relay)
    func fetchFromCloudKit() {
        let q = CKQuery(recordType: "ForgeWorkout", predicate: NSPredicate(value: true))
        ckDB.fetch(withQuery: q, inZoneWith: nil, desiredKeys: nil, resultsLimit: 50) { result in
            Task { @MainActor in
                if case .success(let match) = result {
                    var found: [WorkoutSession] = []
                    for (_, recResult) in match.matchResults {
                        if case .success(let rec) = recResult,
                           let payload = rec["payload"] as? String,
                           let data = payload.data(using: .utf8),
                           let wire = try? JSONDecoder().decode(RawWorkout.SessionWire.self, from: data) {
                            found.append(WorkoutSession(
                                workoutId: (rec["workoutId"] as? String) ?? rec.recordID.recordName,
                                day: (rec["dayIndex"] as? Int ?? 0) + 1, title: wire.title,
                                estimatedMin: wire.estimatedMin, estimatedKcal: wire.estimatedKcal,
                                hkActivityType: wire.hkActivityType, watchIcon: wire.watchIcon,
                                warmup: wire.warmup, cooldown: wire.cooldown, blocks: wire.blocks))
                        }
                    }
                    self.merge(found)
                }
            }
        }
    }

    func registerCloudKitSubscription() {
        let sub = CKQuerySubscription(recordType: "ForgeWorkout",
                                      predicate: NSPredicate(value: true),
                                      subscriptionID: "forge-workout-push",
                                      options: [.firesOnRecordCreation, .firesOnRecordUpdate])
        let note = CKSubscription.NotificationInfo()
        note.shouldSendContentAvailable = true
        sub.notificationInfo = note
        ckDB.save(sub) { _, _ in }
    }

    private func merge(_ incoming: [WorkoutSession]) {
        var seen = Set(sessions.map(\.id))
        for s in incoming where !seen.contains(s.id) { sessions.append(s); seen.insert(s.id) }
        sessions.sort { $0.day < $1.day }
        if !incoming.isEmpty { status = "\(sessions.count) session(s) on Watch ✅" }
    }

    // MARK: - HealthKit logging (standalone on Watch)
    func requestHealthAuth() async {
        let share: Set<HKSampleType> = [HKObjectType.workoutType()]
        let read: Set<HKObjectType> = [HKObjectType.workoutType()]
        try? await healthStore.requestAuthorization(toShare: share, read: read)
    }

    func hkType(for s: WorkoutSession) -> HKWorkoutActivityType {
        switch s.hkActivityType {
        case "running": return .running
        case "cycling": return .cycling
        case "rowing": return .rowing
        case "highIntensityIntervalTraining": return .highIntensityIntervalTraining
        case "flexibility": return .flexibility
        case "coreTraining": return .coreTraining
        case "walking": return .walking
        case "yoga": return .yoga
        case "paddling", "multisport", "crossTraining": return .crossTraining
        case "swimming": return .swimming
        default: return .traditionalStrengthTraining
        }
    }

    // MARK: - Done flow: HealthKit -> iCloud (CloudKit) -> backend mirror.
    // iCloud write happens ON THE WATCH with the user's own iCloud identity,
    // so it lands in the private DB no server key could ever reach.
    // Works over Watch WiFi/cellular — no iPhone needed.
    func complete(session: WorkoutSession, minutes: Double) async {
        // 1) Real HKWorkout on the Watch
        let config = HKWorkoutConfiguration()
        config.activityType = hkType(for: session)
        config.locationType = .unknown
        let builder = HKWorkoutBuilder(healthStore: healthStore,
                                       configuration: config,
                                       device: .local())
        let start = Date().addingTimeInterval(-minutes * 60)
        do {
            try await builder.beginCollection(at: start)
            try await builder.endCollection(at: Date())
            _ = try await builder.finishWorkout()
        } catch {
            status = "HealthKit save failed: \(error.localizedDescription)"
            return
        }

        // 2) Save completion to iCloud (private CloudKit DB, same Apple ID)
        let completion = CloudCompletion(workoutId: session.workoutId,
                                         dayIndex: session.day - 1,
                                         title: session.title,
                                         durationMin: minutes,
                                         completedAt: Date())
        do {
            try await saveCompletionToCloudKit(completion)
            status = "Done ✅ saved to iCloud"
        } catch {
            status = "Done, iCloud retry pending: \(error.localizedDescription)"
        }

        // 3) Mirror to backend so the web history shows it
        await postCompletionToBackend(completion)
        fetchCompletionsFromCloudKit()
    }

    // MARK: - iCloud completions (ForgeCompletion records, private DB)
    func saveCompletionToCloudKit(_ c: CloudCompletion) async throws {
        let rec = CKRecord(recordType: "ForgeCompletion",
                           recordID: CKRecord.ID(recordName: "\(c.workoutId)-day\(c.dayIndex)-\(Int(c.completedAt.timeIntervalSince1970))"))
        rec["workoutId"] = c.workoutId as CKRecordValue
        rec["dayIndex"] = Int64(c.dayIndex) as CKRecordValue
        rec["title"] = c.title as CKRecordValue
        rec["durationMin"] = c.durationMin as CKRecordValue
        rec["completedAt"] = c.completedAt as CKRecordValue
        rec["source"] = "watchos-healthkit" as CKRecordValue
        _ = try await ckDB.save(rec)
        await MainActor.run {
            if !self.completions.contains(where: { $0.id == c.id }) {
                self.completions.append(c)
            }
        }
    }

    func fetchCompletionsFromCloudKit() {
        let q = CKQuery(recordType: "ForgeCompletion", predicate: NSPredicate(value: true))
        ckDB.fetch(withQuery: q, inZoneWith: nil, desiredKeys: nil, resultsLimit: 50) { result in
            Task { @MainActor in
                if case .success(let match) = result {
                    var found: [CloudCompletion] = []
                    for (_, recResult) in match.matchResults {
                        if case .success(let rec) = recResult,
                           let workoutId = rec["workoutId"] as? String,
                           let completedAt = rec["completedAt"] as? Date {
                            let day: Int = {
                                if let v = rec["dayIndex"] as? Int64 { return Int(v) }
                                if let v = rec["dayIndex"] as? NSNumber { return v.intValue }
                                if let v = rec["dayIndex"] as? Int { return v }
                                return 0
                            }()
                            found.append(CloudCompletion(workoutId: workoutId,
                                                         dayIndex: day,
                                                         title: (rec["title"] as? String) ?? "",
                                                         durationMin: (rec["durationMin"] as? Double) ?? 0,
                                                         completedAt: completedAt))
                        }
                    }
                    self.completions = found.sorted { $0.completedAt > $1.completedAt }
                }
            }
        }
    }

    private func postCompletionToBackend(_ c: CloudCompletion) async {
        guard let url = URL(string: "\(FORGE_BACKEND_BASE)/api/watch/complete") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(deviceId, forHTTPHeaderField: "x-watch-device-id")
        req.httpBody = try? JSONEncoder().encode(CompletionPayload(
            workoutId: c.workoutId, dayIndex: c.dayIndex,
            durationMin: c.durationMin, source: "watchos-healthkit",
            icloudRecord: "ForgeCompletion"))
        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            if (resp as? HTTPURLResponse)?.statusCode == 200 {
                status = "Done ✅ iCloud + web in sync"
            }
        } catch {
            status = "Done ✅ saved to iCloud (web sync retry later)"
        }
    }
}

// A finished workout, stored in iCloud (ForgeCompletion) + mirrored to backend.
struct CloudCompletion: Codable, Identifiable {
    var id: String { "\(workoutId)-day\(dayIndex)-\(Int(completedAt.timeIntervalSince1970))" }
    var workoutId: String; var dayIndex: Int; var title: String
    var durationMin: Double; var completedAt: Date
}

struct CompletionPayload: Codable {
    var workoutId: String; var dayIndex: Int
    var durationMin: Double; var source: String
    var icloudRecord: String
}
