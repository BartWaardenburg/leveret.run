import Foundation

/// The values of a run that decide its result in the runs list.
public struct RunResultInput: Sendable {
    public let id: String
    /// The start in milliseconds since 1970.
    public let startedAt: Int64
    public let isTest: Bool
    /// `true` when the power of the run is on the scale of the active power source.
    public let isOnActiveScale: Bool
    public let bestPowers: [PowerCurvePoint]

    public init(id: String, startedAt: Int64, isTest: Bool, isOnActiveScale: Bool, bestPowers: [PowerCurvePoint]) {
        self.id = id
        self.startedAt = startedAt
        self.isTest = isTest
        self.isOnActiveScale = isOnActiveScale
        self.bestPowers = bestPowers
    }
}

/// The result of a run in the runs list: the critical power of a test, or the personal best that the run holds.
///
/// The rules are the same as `resultOf` in `apps/web/src/app/pages/RunsPage.ts`.
public enum RunResult: Hashable, Sendable {
    case criticalPower(watts: Double)
    /// The best power of all runs over a standard duration, such as `5 min`.
    case personalBest(watts: Double, duration: String)

    /// The standard durations of the bests, shortest first, as `BEST_DURATIONS` in `apps/web/src/app/runStats.ts`.
    private static let durations: [(seconds: Int, name: String)] = [
        (60, "1 min"), (180, "3 min"), (300, "5 min"), (720, "12 min"), (1200, "20 min"), (3600, "60 min"),
    ]

    /// The share past a standard duration that a longer point of the power curve can have and still count for it.
    private static let durationTolerance = 1.1

    public var watts: Double {
        switch self {
        case let .criticalPower(watts), let .personalBest(watts, _): watts
        }
    }

    /// The text after the power, `CP` or for example `5 min PR`.
    public var label: String {
        switch self {
        case .criticalPower: "CP"
        case let .personalBest(_, duration): "\(duration) PR"
        }
    }

    /// The result in watts, for example `305 W CP` or `312 W 5 min PR`.
    public var text: String { "\(RunFormat.whole(watts)) W \(label)" }

    /// Returns the result of each run that has one, by run id. `cpWatts` has the critical power that a run set, by run id.
    ///
    /// A test run with a critical power shows it. Another run shows the longest standard duration at which it holds the best.
    public static func byRun(_ runs: [RunResultInput], cpWatts: [String: Double]) -> [String: RunResult] {
        var results: [String: RunResult] = [:]
        let measured = runs.filter(\.isOnActiveScale)
        // A longer duration comes later and replaces a shorter one.
        for (seconds, name) in durations {
            if let best = best(of: measured, seconds: seconds) {
                results[best.id] = .personalBest(watts: best.watts, duration: name)
            }
        }
        for run in runs where run.isTest {
            if let watts = cpWatts[run.id], watts.isFinite { results[run.id] = .criticalPower(watts: watts) }
        }
        return results
    }

    /// The best power over `seconds` and the run that holds it. The earlier run keeps a tie.
    private static func best(of runs: [RunResultInput], seconds: Int) -> (id: String, watts: Double)? {
        var best: (run: RunResultInput, watts: Double)?
        for run in runs {
            guard let watts = power(run.bestPowers, seconds: seconds) else { continue }
            if let held = best, watts < held.watts || (watts == held.watts && run.startedAt >= held.run.startedAt) { continue }
            best = (run, watts)
        }
        return best.map { ($0.run.id, $0.watts) }
    }

    /// The power at exactly `seconds`, or else at the shortest longer duration within the tolerance.
    private static func power(_ curve: [PowerCurvePoint], seconds: Int) -> Double? {
        let limit = Double(seconds) * durationTolerance
        return curve
            .filter { $0.durationSec >= seconds && Double($0.durationSec) <= limit && $0.watts.isFinite && $0.watts > 0 }
            .min { $0.durationSec < $1.durationSec }?
            .watts
    }
}
