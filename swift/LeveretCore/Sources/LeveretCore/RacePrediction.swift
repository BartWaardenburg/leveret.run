import Foundation

// The Codable copies of the documents in `packages/contract/src/Prediction.ts`.
// The server leaves out an absent value, so each optional decodes from a missing key.

/// The predicted time of a race over one distance, from `RacePrediction`.
public struct RacePrediction: Codable, Hashable, Sendable, Identifiable {
    /// Where the width of the range comes from.
    public enum RangeSource: String, Codable, Hashable, Sendable {
        case ownRaces = "own-races"
        case published
    }

    public var distanceM: Double
    public var seconds: Double
    /// The fast end of the range.
    public var lowSeconds: Double
    /// The slow end of the range.
    public var highSeconds: Double
    public var powerWatts: Double
    public var rangeSource: RangeSource
    public var riegelSeconds: Double?
    public var danielsSeconds: Double?

    public var id: Double { distanceM }

    public init(
        distanceM: Double, seconds: Double, lowSeconds: Double, highSeconds: Double, powerWatts: Double,
        rangeSource: RangeSource = .published, riegelSeconds: Double? = nil, danielsSeconds: Double? = nil
    ) {
        self.distanceM = distanceM
        self.seconds = seconds
        self.lowSeconds = lowSeconds
        self.highSeconds = highSeconds
        self.powerWatts = powerWatts
        self.rangeSource = rangeSource
        self.riegelSeconds = riegelSeconds
        self.danielsSeconds = danielsSeconds
    }
}

/// What the goal of the runner needs, from `PredictionTarget`.
public struct PredictionTarget: Codable, Hashable, Sendable {
    /// The middle of the goal range.
    public var targetSeconds: Double
    public var requiredCpWatts: Double
    /// The required critical power minus the current one.
    public var gapWatts: Double
    public var insideRange: Bool

    public init(targetSeconds: Double, requiredCpWatts: Double, gapWatts: Double, insideRange: Bool) {
        self.targetSeconds = targetSeconds
        self.requiredCpWatts = requiredCpWatts
        self.gapWatts = gapWatts
        self.insideRange = insideRange
    }
}

/// The prediction after one run, or after a change of the critical power setting, from `PredictionPoint`.
public struct PredictionPoint: Codable, Hashable, Sendable {
    public var date: String
    public var distanceM: Double
    public var seconds: Double
    public var lowSeconds: Double
    public var highSeconds: Double
    /// The run of the point, or `nil` after a change of the critical power setting.
    public var runId: String?

    public init(date: String, distanceM: Double, seconds: Double, lowSeconds: Double, highSeconds: Double, runId: String? = nil) {
        self.date = date
        self.distanceM = distanceM
        self.seconds = seconds
        self.lowSeconds = lowSeconds
        self.highSeconds = highSeconds
        self.runId = runId
    }
}

/// The predicted time before and after one run, from `PredictionEffect`.
public struct PredictionEffect: Codable, Hashable, Sendable {
    public var distanceM: Double
    public var beforeSeconds: Double
    public var afterSeconds: Double

    public init(distanceM: Double, beforeSeconds: Double, afterSeconds: Double) {
        self.distanceM = distanceM
        self.beforeSeconds = beforeSeconds
        self.afterSeconds = afterSeconds
    }
}

/// The reason that a runner has no prediction, from `PredictionRefusal`.
public enum PredictionRefusal: String, Codable, Hashable, Sendable {
    case noCp = "no-cp"
    case tooFewRuns = "too-few-runs"
}

/// The response of `GET /prediction`, from `PredictionDocument`. The phone reads no row of the back-test.
public struct PredictionDocument: Codable, Hashable, Sendable {
    public struct Backtest: Codable, Hashable, Sendable {
        /// The races of the runner that the server compared with a prediction.
        public var raceCount: Int

        public init(raceCount: Int) { self.raceCount = raceCount }
    }

    /// Where the critical power comes from.
    public enum CpSource: String, Codable, Hashable, Sendable {
        case manual, fitted
    }

    public var version: Int
    public var cpWatts: Double?
    public var cpSource: CpSource?
    public var refusal: PredictionRefusal?
    public var goalRace: GoalRace?
    /// The prediction for the goal race. Absent for a distance outside the model.
    public var goal: RacePrediction?
    public var target: PredictionTarget?
    /// The predictions of the standard distances.
    public var standard: [RacePrediction]
    /// The points of the last 180 days, oldest first, for the goal distance or for the half marathon.
    public var history: [PredictionPoint]
    public var backtest: Backtest
    /// The days with a critical power setting that the server could not read. The prediction then uses the setting before that day.
    public var unreadableCpDates: [String]?

    public init(
        version: Int = 1, cpWatts: Double? = nil, cpSource: CpSource? = nil, refusal: PredictionRefusal? = nil, goalRace: GoalRace? = nil,
        goal: RacePrediction? = nil, target: PredictionTarget? = nil, standard: [RacePrediction] = [], history: [PredictionPoint] = [], backtest: Backtest = Backtest(raceCount: 0),
        unreadableCpDates: [String]? = nil
    ) {
        self.version = version
        self.cpWatts = cpWatts
        self.cpSource = cpSource
        self.refusal = refusal
        self.goalRace = goalRace
        self.goal = goal
        self.target = target
        self.standard = standard
        self.history = history
        self.backtest = backtest
        self.unreadableCpDates = unreadableCpDates
    }

    /// The change of the prediction that came with a run.
    ///
    /// The server computes the history again after each change of the runs, the goal or the critical power. The value
    /// in a stored run detail is older, so it counts only for a run from before the history.
    public func effect(ofRun runId: String, on day: String, stored: PredictionEffect?) -> PredictionEffect? {
        guard refusal == nil else { return nil }
        guard let first = history.first, day >= first.date else { return stored }
        guard let index = history.firstIndex(where: { $0.runId == runId }) else { return nil }
        guard index > 0 else { return stored }
        return PredictionEffect(distanceM: history[index].distanceM, beforeSeconds: history[index - 1].seconds, afterSeconds: history[index].seconds)
    }
}

/// The facts that a prediction follows from: the goal race, a manual critical power, and the runs with their race marks.
///
/// A fitted critical power follows from the runs, so it is no fact of its own.
public struct PredictionFacts: Codable, Hashable, Sendable {
    public var goalRace: GoalRace?
    public var manualCpWatts: Double?
    /// The digest of the runs, from ``digest(ofRuns:)``.
    public var runs: String

    public init(goalRace: GoalRace?, manualCpWatts: Double?, runs: String) {
        self.goalRace = goalRace
        self.manualCpWatts = manualCpWatts
        self.runs = runs
    }

    /// One text for the measured values and the race marks of all runs. The order of `runs` does not count.
    public static func digest(ofRuns runs: [String]) -> String {
        SHA256.hex(Data(runs.sorted().joined(separator: "\n").utf8))
    }
}

/// A prediction with the facts that it belongs to. The phone stores both together.
public struct StoredPrediction: Codable, Hashable, Sendable {
    public let document: PredictionDocument
    public let facts: PredictionFacts

    /// Takes the goal race and the critical power from the answer of the server. `runs` is the digest of the runs
    /// that the phone had when it sent the request.
    public init(_ document: PredictionDocument, runs: String) {
        self.document = document
        facts = PredictionFacts(goalRace: document.goalRace, manualCpWatts: document.cpSource == .manual ? document.cpWatts : nil, runs: runs)
    }

    /// The prediction, or `nil` when it belongs to other facts than `present`.
    public func document(for present: PredictionFacts) -> PredictionDocument? { facts == present ? document : nil }
}

/// The names of race distances.
public enum RaceDistance {
    /// The name of a standard distance, for example `Half marathon`, or the distance in `unit`.
    public static func name(meters: Double, unit: DistanceUnitChoice) -> String {
        switch meters.rounded() {
        case 21_097, 21_098: "Half marathon"
        case 42_195: "Marathon"
        case 5000: "5 km"
        case 10_000: "10 km"
        default: unit.stepLength(meters: meters)
        }
    }
}
