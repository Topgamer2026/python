// SwimWorkoutKit — optional bridge into Apple's preinstalled Workout app.
//
// What this does: converts a SwimPlan WorkoutSession (pool swim intervals)
// into a WorkoutKit CustomWorkout (.swimming) wrapped in a WorkoutPlan, then
// opens it in the Workout app via plan.openInWorkoutApp(). The Workout app
// prompts for pool length and auto-converts distances (WWDC24 session 10084).
//
// What this can NOT do: run from the website. Apple offers no web-only path
// into the Workout app — this file only works inside the native Watch app
// installed on the Watch (one-time install via Xcode or TestFlight; needs
// watchOS 11+). The web view (/watch/<code>) remains the no-install default.
//
// Requires: watchOS 11+, Xcode 16+ to build. Everything here is
// @available-gated so the app still compiles/runs on watchOS 10 (the
// Workout-app section is hidden there).

import Foundation
import HealthKit
import WorkoutKit

enum SwimWorkoutKitError: Error, LocalizedError {
    case swimNotSupported
    case noIntervals
    case buildFailed(String)

    var errorDescription: String? {
        switch self {
        case .swimNotSupported:
            return "This Watch can't build swim workouts (needs watchOS 11+)."
        case .noIntervals:
            return "This session has no swim intervals to send."
        case .buildFailed(let detail):
            return "Workout app rejected the swim: \(detail)"
        }
    }
}

@available(watchOS 11.0, *)
enum SwimWorkoutKit {
    private static let activity: HKWorkoutActivityType = .swimming
    // SwimPlan generates pool-only sessions. Pool Swim is length-based, so
    // .indoor is the right location; the Workout app still prompts for pool
    // length (25m/25yd/50m) at start and auto-converts distances.
    private static let location: HKWorkoutSessionLocationType = .indoor

    // MARK: - Public entry points

    /// Build a WorkoutKit CustomWorkout from one SwimPlan session.
    static func customWorkout(for session: WorkoutSession) throws -> CustomWorkout {
        guard CustomWorkout.supportsActivity(activity) else {
            throw SwimWorkoutKitError.swimNotSupported
        }
        let blocks = try session.blocks.map(blockToIntervalBlock)
        guard !blocks.isEmpty else {
            throw SwimWorkoutKitError.noIntervals
        }
        let warmup = WorkoutStep(goal: openGoal(fallbackSeconds: 300),
                                 alert: nil,
                                 displayName: "Warm-up")
        let cooldown = WorkoutStep(goal: openGoal(fallbackSeconds: 180),
                                   alert: nil,
                                   displayName: "Cool-down")
        // Note: CustomWorkout's init is non-throwing (defaults exist for every
        // parameter); validation happens when opening/syncing the plan, and
        // those errors surface via openInWorkoutApp() in the UI.
        return CustomWorkout(activity: activity,
                             location: location,
                             displayName: "SwimPlan Day \(session.day): \(session.title)",
                             warmup: warmup,
                             blocks: blocks,
                             cooldown: cooldown)
    }

    /// Wrap the session in a WorkoutPlan ready for openInWorkoutApp().
    static func plan(for session: WorkoutSession) throws -> WorkoutPlan {
        let workout = try customWorkout(for: session)
        return WorkoutPlan(.custom(workout), id: UUID())
    }

    // MARK: - Blocks -> IntervalBlocks

    private static func blockToIntervalBlock(_ block: ExerciseBlock) throws -> IntervalBlock {
        let work = IntervalStep(.work, goal: workGoal(for: block), alert: nil)
        var steps = [work]
        if block.restSec > 0 {
            let recovery = IntervalStep(.recovery, goal: recoveryGoal(restSec: block.restSec), alert: nil)
            steps.append(recovery)
        }
        // "8 × 50m" -> repeat [swim 50m + rest] 8 times.
        let iterations = parseInterval(from: block.reps)?.iterations ?? 1
        return IntervalBlock(steps: steps, iterations: max(1, iterations))
    }

    // MARK: - Goals (preferred -> fallback, checked with supportsGoal)

    private static func workGoal(for block: ExerciseBlock) -> WorkoutGoal {
        if let parsed = parseInterval(from: block.reps) {
            let distance = Measurement(value: parsed.meters, unit: UnitLength.meters)
            let time = Measurement(value: estimateSeconds(forMeters: parsed.meters),
                                   unit: UnitDuration.seconds)
            let swimGoal = WorkoutGoal.poolSwimDistanceWithTime(distance, time)
            if CustomWorkout.supportsGoal(swimGoal, activity: activity, location: location) {
                return swimGoal
            }
            let distanceGoal = WorkoutGoal.distance(parsed.meters, .meters)
            if CustomWorkout.supportsGoal(distanceGoal, activity: activity, location: location) {
                return distanceGoal
            }
        }
        // Unparseable reps (e.g. technique drills): timed step as a estimate.
        return .time(120, .seconds)
    }

    private static func recoveryGoal(restSec: Int) -> WorkoutGoal {
        let goal = WorkoutGoal.time(Double(max(5, restSec)), .seconds)
        if CustomWorkout.supportsGoal(goal, activity: activity, location: location) {
            return goal
        }
        return .open
    }

    private static func openGoal(fallbackSeconds: Double) -> WorkoutGoal {
        if CustomWorkout.supportsGoal(.open, activity: activity, location: location) {
            return .open
        }
        return .time(fallbackSeconds, .seconds)
    }

    /// Rough pace estimate (2:00 / 100m) so the distance-with-time goal has a
    /// sane countdown. The swimmer's actual pace governs the real swim.
    private static func estimateSeconds(forMeters meters: Double) -> Double {
        return max(20, meters * 1.2)
    }

    // MARK: - Parsing server reps strings ("8 × 50m", "4 x 100m")

    /// Returns (iterations, meters) from strings like "8 × 50m".
    static func parseInterval(from reps: String) -> (iterations: Int, meters: Double)? {
        // Normalise the multiplication sign and split on it.
        let cleaned = reps.replacingOccurrences(of: "×", with: "x")
        let parts = cleaned.split(separator: "x", maxSplits: 1).map {
            $0.trimmingCharacters(in: .whitespaces)
        }
        guard parts.count == 2,
              let iterations = Int(parts[0]),
              iterations > 0 else { return nil }
        // Expect "<number>m" (allow decimals, e.g. "4 x 12.5m").
        var metersText = parts[1].lowercased()
        guard metersText.hasSuffix("m") else { return nil }
        metersText.removeLast()
        metersText = metersText.trimmingCharacters(in: .whitespaces)
        guard let meters = Double(metersText), meters > 0 else { return nil }
        return (iterations, meters)
    }
}
