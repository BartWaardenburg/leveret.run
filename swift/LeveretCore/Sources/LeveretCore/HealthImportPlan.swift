import Foundation

/// The access of the phone to the running workouts of Apple Health.
public enum HealthAccessState: String, Codable, Hashable, Sendable {
    /// The build or the device has no Apple Health.
    case unavailable
    /// The phone did not ask yet: the system would show the access sheet.
    case notAsked
    /// The phone asked, and the query gives workouts.
    case connected
    /// The phone asked, and the query gives no workout at all. Apple Health hides a refused read, so
    /// this state also covers a runner without workouts.
    case noAccess
}

/// The class of one source run of Apple Health against the runs of Leveret.
public enum HealthRunClass: Codable, Hashable, Sendable {
    /// The Leveret watch wrote this workout. Its recording is the source of the run.
    case ownRecording
    /// The run of Leveret with this identifier is the same run.
    case duplicate(runId: String)
    /// Leveret does not have this run.
    case new
}

/// A run of Leveret for the duplicate rule.
public struct KnownRun: Hashable, Sendable {
    public var runId: String
    public var window: RunTimeWindow

    public init(runId: String, window: RunTimeWindow) {
        self.runId = runId
        self.window = window
    }
}

/// One source run with its class.
public struct ClassifiedHealthRun: Codable, Hashable, Sendable, Identifiable {
    public var run: HealthSourceRun
    public var runClass: HealthRunClass

    public init(run: HealthSourceRun, runClass: HealthRunClass) {
        self.run = run
        self.runClass = runClass
    }

    public var id: String { run.id }
}

/// The result of the last query of Apple Health on this iPhone.
///
/// The phone keeps it in a file that is excluded from the backup. It never goes to the server, to the
/// App Group or to the watch.
public struct HealthLedger: Codable, Hashable, Sendable {
    /// The time of the query in milliseconds since 1970.
    public var queriedAtMs: Int64
    /// The source runs of the query, newest first.
    public var runs: [ClassifiedHealthRun]

    public init(queriedAtMs: Int64, runs: [ClassifiedHealthRun]) {
        self.queriedAtMs = queriedAtMs
        self.runs = runs
    }

    /// The runs that Leveret does not have.
    public var newRuns: [HealthSourceRun] {
        runs.compactMap { $0.runClass == .new ? $0.run : nil }
    }
}

/// The dry run of the Apple Health import of ADR 0008: classification only, nothing goes to the server.
public enum HealthImportPlan {
    /// The bundle identifier prefix of the Leveret applications.
    public static let ownBundlePrefix = "run.leveret.app"
    /// The days of history that the query reads.
    public static let lookbackDays = 90
    /// The largest number of workouts that the query reads.
    public static let queryLimit = 200
    /// The shortest time between two queries at scene activation.
    public static let queryIntervalMs: Int64 = 15 * 60 * 1000

    /// Classifies one source run. The first match wins: own recording, then duplicate, then new.
    public static func classify(_ run: HealthSourceRun, known: [KnownRun]) -> HealthRunClass {
        if run.sourceBundleId.hasPrefix(ownBundlePrefix) { return .ownRecording }
        if let match = known.first(where: { RunDuplicate.isDuplicate(run.window, $0.window) }) {
            return .duplicate(runId: match.runId)
        }
        return .new
    }

    /// Classifies each source run, in the order of `runs`.
    public static func classify(_ runs: [HealthSourceRun], known: [KnownRun]) -> [ClassifiedHealthRun] {
        runs.map { ClassifiedHealthRun(run: $0, runClass: classify($0, known: known)) }
    }

    /// The access state from the facts that Apple Health gives.
    ///
    /// - Parameters:
    ///   - isAvailable: `false` when the device or the build has no Apple Health.
    ///   - wouldShowSheet: `true` when the system would show the access sheet.
    ///   - workoutCount: the number of workouts of the last query, or `nil` before a query.
    public static func accessState(isAvailable: Bool, wouldShowSheet: Bool, workoutCount: Int?) -> HealthAccessState {
        guard isAvailable else { return .unavailable }
        if wouldShowSheet { return .notAsked }
        guard let workoutCount else { return .connected }
        return workoutCount == 0 ? .noAccess : .connected
    }

    /// `true` when a query at scene activation is due: no query yet, or the last one is 15 minutes old.
    public static func isQueryDue(lastQueryMs: Int64?, nowMs: Int64) -> Bool {
        guard let lastQueryMs else { return true }
        return nowMs - lastQueryMs >= queryIntervalMs || nowMs < lastQueryMs
    }
}
