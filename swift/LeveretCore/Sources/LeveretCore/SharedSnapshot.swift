import Foundation

/// The values that the Home Screen widgets show. The phone writes it; the widget extension reads it.
/// It holds no token, no account identifier and no value from Apple Health.
public struct SharedSnapshot: Codable, Hashable, Sendable {
    /// The version of the file format. A change that an old file does not decode with increments it, so that file
    /// reads as missing. A new optional value does not increment it.
    public static let formatVersion = 1
    /// The App Group that the phone and the widget extension share.
    public static let appGroup = "group.run.leveret.shared"
    /// The name of the snapshot file in the App Group container.
    public static let fileName = "shared-snapshot.json"

    /// Where the values come from.
    public enum Source: String, Codable, Sendable {
        case demo
        case live
    }

    /// The fitness values of the account.
    public struct Fitness: Codable, Hashable, Sendable {
        /// The critical power in use, in watts.
        public var cpWatts: Double?
        /// The anaerobic capacity of the fit of the phone, in joules.
        public var wPrimeJoules: Double?
        /// The fitness at the end of `formDate`.
        public var fitness: Double?
        /// The fatigue at the end of `formDate`.
        public var fatigue: Double?
        /// The form at the end of `formDate`. ``WidgetContent/fitness(snapshot:today:)`` carries it over the later days.
        public var form: Double?
        /// The day of `fitness`, `fatigue` and `form` as `yyyy-MM-dd`.
        public var formDate: String?
        /// The prediction of the server for the goal race.
        public var goal: GoalPrediction?

        public init(
            cpWatts: Double? = nil, wPrimeJoules: Double? = nil, fitness: Double? = nil, fatigue: Double? = nil, form: Double? = nil,
            formDate: String? = nil, goal: GoalPrediction? = nil
        ) {
            self.cpWatts = cpWatts
            self.wPrimeJoules = wPrimeJoules
            self.fitness = fitness
            self.fatigue = fatigue
            self.form = form
            self.formDate = formDate
            self.goal = goal
        }
    }

    /// The predicted time of the goal race.
    public struct GoalPrediction: Codable, Hashable, Sendable {
        public var distanceM: Double
        public var seconds: Double

        public init(distanceM: Double, seconds: Double) {
            self.distanceM = distanceM
            self.seconds = seconds
        }
    }

    /// One planned run of the coming days.
    public struct PlannedRun: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
        /// The day as `yyyy-MM-dd`.
        public var date: String
        public var family: RecordingFamily?
        /// The planned distance, or `nil` when the server does not know it.
        public var plannedMeters: Double?
        /// The planned time, or `nil` when the server does not know it.
        public var plannedSeconds: Double?
        public var steps: [PreparedStep]
        /// `true` only when the watch reported this run in its cache.
        public var onWatch: Bool

        public init(
            id: String,
            name: String,
            date: String,
            family: RecordingFamily?,
            plannedMeters: Double?,
            plannedSeconds: Double?,
            steps: [PreparedStep],
            onWatch: Bool
        ) {
            self.id = id
            self.name = name
            self.date = date
            self.family = family
            self.plannedMeters = plannedMeters
            self.plannedSeconds = plannedSeconds
            self.steps = steps
            self.onWatch = onWatch
        }
    }

    /// The distance of the current week.
    public struct Week: Codable, Hashable, Sendable {
        /// The Monday of the week as `yyyy-MM-dd`.
        public var startDate: String
        public var doneKm: Double
        /// The planned distance, or `nil` when the server does not know it.
        public var plannedKm: Double?

        public init(startDate: String, doneKm: Double, plannedKm: Double?) {
            self.startDate = startDate
            self.doneKm = doneKm
            self.plannedKm = plannedKm
        }
    }

    public var version: Int
    /// The time of the write in milliseconds since 1970.
    public var generatedAtMs: Int64
    public var source: Source
    public var distanceUnit: DistanceUnitChoice
    public var fitness: Fitness?
    /// The planned runs from today, at most 7, oldest first. Skipped and done days are not in it.
    public var upcoming: [PlannedRun]
    public var week: Week?

    public init(
        version: Int = SharedSnapshot.formatVersion,
        generatedAtMs: Int64,
        source: Source,
        distanceUnit: DistanceUnitChoice,
        fitness: Fitness?,
        upcoming: [PlannedRun],
        week: Week?
    ) {
        self.version = version
        self.generatedAtMs = generatedAtMs
        self.source = source
        self.distanceUnit = distanceUnit
        self.fitness = fitness
        self.upcoming = upcoming
        self.week = week
    }
}
