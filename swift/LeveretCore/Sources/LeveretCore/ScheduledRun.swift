import Foundation

/// Where the workout of a scheduled run comes from, from `WorkoutSource`.
public enum WorkoutSource: Hashable, Sendable {
    /// A workout that the runner saved.
    case saved(workoutId: String)
    /// A catalogue template with its values. A value that is not in `values` takes its default.
    case template(templateId: String, values: [String: Double])
}

extension WorkoutSource: Codable {
    private enum CodingKeys: String, CodingKey { case type, workoutId, templateId, values }
    private enum Kind: String, Codable { case saved, template }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Kind.self, forKey: .type) {
        case .saved:
            self = .saved(workoutId: try container.decode(String.self, forKey: .workoutId))
        case .template:
            self = .template(
                templateId: try container.decode(String.self, forKey: .templateId),
                values: try container.decode([String: Double].self, forKey: .values)
            )
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .saved(workoutId):
            try container.encode(Kind.saved, forKey: .type)
            try container.encode(workoutId, forKey: .workoutId)
        case let .template(templateId, values):
            try container.encode(Kind.template, forKey: .type)
            try container.encode(templateId, forKey: .templateId)
            try container.encode(values, forKey: .values)
        }
    }
}

/// The name and the family of a workout document. The phone reads no other field of the document.
public struct WorkoutTitle: Codable, Hashable, Sendable {
    public var name: String
    public var family: RecordingFamily

    public init(name: String, family: RecordingFamily) {
        self.name = name
        self.family = family
    }
}

/// The planned time, distance and load of a workout. The server leaves out a value that it cannot compute.
public struct PlannedTotals: Codable, Hashable, Sendable {
    public var seconds: Double?
    public var distanceM: Double?
    public var load: Double?

    public init(seconds: Double? = nil, distanceM: Double? = nil, load: Double? = nil) {
        self.seconds = seconds
        self.distanceM = distanceM
        self.load = load
    }

    public var km: Double? { distanceM.map { $0 / 1000 } }
}

/// The state of a scheduled run on the server.
public enum ScheduledRunStatus: String, Codable, Hashable, Sendable {
    case planned, skipped, done
}

/// Who made a scheduled run, from `ScheduledRunOrigin`.
public enum ScheduledRunOrigin: String, Codable, Hashable, Sendable {
    case user, plan
}

/// A workout on a calendar day of the runner, from `ScheduledRun`.
///
/// The encoded form has the keys of the server, so the cache and the response decode with one type.
public struct ScheduledRun: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    /// The day as `yyyy-MM-dd`.
    public var date: String
    public var source: WorkoutSource
    public var workout: WorkoutTitle
    public var routeId: String?
    public var status: ScheduledRunStatus
    /// The recorded run of a done run.
    public var runId: String?
    public var revision: Int
    /// The steps with absolute targets. Empty when a target needs a critical power and the server knows none.
    @WireSteps public var steps: [PreparedStep]
    public var totals: PlannedTotals
    /// `nil` for a run from an older cache.
    public var origin: ScheduledRunOrigin?
    /// `true` for a run of the plan that a generation does not change. `nil` for a run from an older cache.
    public var locked: Bool?

    public init(
        id: String, date: String, source: WorkoutSource, workout: WorkoutTitle, routeId: String? = nil,
        status: ScheduledRunStatus = .planned, runId: String? = nil, revision: Int = 1, steps: [PreparedStep] = [],
        totals: PlannedTotals = PlannedTotals(), origin: ScheduledRunOrigin? = nil, locked: Bool? = nil
    ) {
        self.id = id
        self.date = date
        self.source = source
        self.workout = workout
        self.routeId = routeId
        self.status = status
        self.runId = runId
        self.revision = revision
        self.steps = steps
        self.totals = totals
        self.origin = origin
        self.locked = locked
    }

    /// `true` when the runner took this run of the plan out of the reach of a generation.
    public var isLocked: Bool { origin == .plan && locked == true }

    /// Tells if the run is locked after `write`, with the rule of the server (`nextLock` in the API).
    ///
    /// A write that changes only the status keeps the lock, because a generation never changes a skipped run.
    public func isLocked(after write: ScheduledRunWrite) -> Bool {
        guard origin == .plan else { return false }
        if let locked = write.locked { return locked }
        let keepsPlan = write.linkedRunId == nil && write.date == date && write.source == source && write.routeId == routeId
        return keepsPlan ? isLocked : true
    }

    public var name: String { workout.name }
    public var family: RecordingFamily { workout.family }

    /// The identifier of the prepared run that the server compiles from this revision (`preparedRunIdOf` in the API).
    public var preparedRunId: String { "sr.\(id).\(revision)" }

    /// The write that stores this run with the changes of `change`. The status and the route stay with the run.
    ///
    /// A done run keeps its status on the server, and the request has no word for it, so it has no write.
    public func write(_ change: (inout ScheduledRunWrite) -> Void) -> ScheduledRunOperation? {
        guard status != .done else { return nil }
        var write = ScheduledRunWrite(date: date, source: source, routeId: routeId, isSkipped: status == .skipped, baseRevision: revision)
        change(&write)
        return .put(id: id, write)
    }

    /// The write that removes this run.
    public var removal: ScheduledRunOperation { .delete(id: id, baseRevision: revision) }
}

/// The body of `PUT /scheduled-runs/:id`.
public struct ScheduledRunWrite: Hashable, Sendable {
    public var date: String
    public var source: WorkoutSource
    public var routeId: String?
    public var isSkipped: Bool
    /// The recorded run that completes the scheduled run, or `nil` to keep the link as it is.
    public var linkedRunId: String?
    /// The revision that the write starts from, or `nil` for a new run.
    public var baseRevision: Int?
    /// `false` gives a run back to the plan. With `nil`, ``ScheduledRun/isLocked(after:)`` gives the lock.
    public var locked: Bool?

    public init(date: String, source: WorkoutSource, routeId: String? = nil, isSkipped: Bool = false, baseRevision: Int? = nil) {
        self.date = date
        self.source = source
        self.routeId = routeId
        self.isSkipped = isSkipped
        self.baseRevision = baseRevision
    }

    /// Gives the run another workout. The run is planned again when it was skipped.
    public mutating func take(_ source: WorkoutSource) {
        self.source = source
        isSkipped = false
    }
}

extension ScheduledRunWrite: Encodable {
    private enum CodingKeys: String, CodingKey { case date, source, routeId, status, link, baseRevision, locked }
    private struct Link: Encodable { let type = "run"; let runId: String }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(date, forKey: .date)
        try container.encode(source, forKey: .source)
        try container.encodeIfPresent(routeId, forKey: .routeId)
        try container.encode(isSkipped ? ScheduledRunStatus.skipped : .planned, forKey: .status)
        try container.encodeIfPresent(linkedRunId.map(Link.init(runId:)), forKey: .link)
        try container.encodeIfPresent(baseRevision, forKey: .baseRevision)
        try container.encodeIfPresent(locked, forKey: .locked)
    }
}

/// One write of `POST /scheduled-runs/batch`.
public enum ScheduledRunOperation: Hashable, Sendable {
    case put(id: String, ScheduledRunWrite)
    case delete(id: String, baseRevision: Int)

    /// The scheduled run that the write names.
    public var id: String {
        switch self {
        case let .put(id, _), let .delete(id, _): id
        }
    }
}

extension ScheduledRunOperation: Encodable {
    private enum CodingKeys: String, CodingKey { case type, id, run, baseRevision }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        switch self {
        case let .put(_, write):
            try container.encode("put", forKey: .type)
            try container.encode(write, forKey: .run)
        case let .delete(_, baseRevision):
            try container.encode("delete", forKey: .type)
            try container.encode(baseRevision, forKey: .baseRevision)
        }
    }
}

/// One parameter of a catalogue template, from `TemplateParam`.
public struct TemplateParameter: Codable, Hashable, Sendable, Identifiable {
    public enum Unit: String, Codable, Hashable, Sendable {
        case count, min, s, km, m, pctCp

        /// The unit for the screen, or `nil` for a count.
        public var symbol: String? {
            switch self {
            case .count: nil
            case .min: "min"
            case .s: "s"
            case .km: "km"
            case .m: "m"
            case .pctCp: "% CP"
            }
        }
    }

    public var key: String
    public var label: String
    public var unit: Unit
    public var min: Double
    public var max: Double
    public var step: Double
    public var `default`: Double

    public var id: String { key }

    public init(key: String, label: String, unit: Unit, min: Double, max: Double, step: Double, default defaultValue: Double) {
        self.key = key
        self.label = label
        self.unit = unit
        self.min = min
        self.max = max
        self.step = step
        self.default = defaultValue
    }

    /// Returns the value `steps` steps from `value`, inside the range of the parameter.
    public func moved(_ value: Double, by steps: Int) -> Double {
        Swift.min(max, Swift.max(min, value + Double(steps) * step))
    }

    /// The number for the screen, without decimals for a whole step.
    public func text(_ value: Double) -> String {
        RunFormat.fixed(value, digits: step.rounded() == step ? 0 : 1)
    }
}

/// One template of `GET /workouts/catalogue`.
public struct WorkoutTemplate: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var family: RecordingFamily
    public var params: [TemplateParameter]
    public var defaultWorkout: WorkoutTitle
    public var defaultTotals: PlannedTotals
    /// The steps of the default values. Empty without a critical power.
    @WireSteps public var defaultSteps: [PreparedStep]

    public init(
        id: String, name: String, family: RecordingFamily, params: [TemplateParameter], defaultWorkout: WorkoutTitle,
        defaultTotals: PlannedTotals, defaultSteps: [PreparedStep]
    ) {
        self.id = id
        self.name = name
        self.family = family
        self.params = params
        self.defaultWorkout = defaultWorkout
        self.defaultTotals = defaultTotals
        self.defaultSteps = defaultSteps
    }

    /// The default value of each parameter.
    public var defaults: [String: Double] {
        Dictionary(params.map { ($0.key, $0.default) }, uniquingKeysWith: { first, _ in first })
    }
}

/// A workout that the runner saved, from `SavedWorkout`.
public struct SavedWorkout: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var workout: WorkoutTitle

    public init(id: String, workout: WorkoutTitle) {
        self.id = id
        self.workout = workout
    }
}

/// The saved workouts and the templates that the runner can put on a day.
public struct WorkoutLibrary: Codable, Hashable, Sendable {
    public var saved: [SavedWorkout]
    public var templates: [WorkoutTemplate]

    public init(saved: [SavedWorkout] = [], templates: [WorkoutTemplate] = []) {
        self.saved = saved
        self.templates = templates
    }
}

/// The plan of a recorded run in its review, from `PlannedForRun`.
public struct PlannedForRun: Codable, Hashable, Sendable {
    public struct Route: Codable, Hashable, Sendable {
        public var id: String
        public var name: String
        public var distanceM: Double
        public var polyline: String

        public init(id: String, name: String, distanceM: Double, polyline: String) {
            self.id = id
            self.name = name
            self.distanceM = distanceM
            self.polyline = polyline
        }
    }

    public var scheduledRunId: String
    public var date: String
    public var workout: WorkoutTitle
    public var totals: PlannedTotals
    public var route: Route?

    public init(scheduledRunId: String, date: String, workout: WorkoutTitle, totals: PlannedTotals, route: Route? = nil) {
        self.scheduledRunId = scheduledRunId
        self.date = date
        self.workout = workout
        self.totals = totals
        self.route = route
    }
}

/// Steps in the JSON form of the server, where `end` and `target` carry a `type`.
///
/// The synthesized form of ``PreparedStep`` nests each case under its name, so it does not read these documents.
@propertyWrapper
public struct WireSteps: Codable, Hashable, Sendable {
    public var wrappedValue: [PreparedStep]

    public init(wrappedValue: [PreparedStep]) {
        self.wrappedValue = wrappedValue
    }

    public init(from decoder: any Decoder) throws {
        wrappedValue = try [WireStep](from: decoder).map(\.step)
    }

    public func encode(to encoder: any Encoder) throws {
        try wrappedValue.map(WireStep.init).encode(to: encoder)
    }
}

private struct WireStep: Codable {
    var name: String
    var kind: PreparedStepKind
    var end: End
    var target: Target

    init(_ step: PreparedStep) {
        name = step.name
        kind = step.kind
        end = End(value: step.end)
        target = Target(value: step.target)
    }

    var step: PreparedStep { PreparedStep(name: name, kind: kind, end: end.value, target: target.value) }

    struct End: Codable {
        let value: PreparedStepEnd

        init(value: PreparedStepEnd) { self.value = value }

        private enum CodingKeys: String, CodingKey { case type, seconds, meters }
        private enum Kind: String, Codable { case time, distance, button }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            switch try container.decode(Kind.self, forKey: .type) {
            case .time: value = .time(seconds: try container.decode(Double.self, forKey: .seconds))
            case .distance: value = .distance(meters: try container.decode(Double.self, forKey: .meters))
            case .button: value = .button
            }
        }

        func encode(to encoder: any Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            switch value {
            case let .time(seconds):
                try container.encode(Kind.time, forKey: .type)
                try container.encode(seconds, forKey: .seconds)
            case let .distance(meters):
                try container.encode(Kind.distance, forKey: .type)
                try container.encode(meters, forKey: .meters)
            case .button:
                try container.encode(Kind.button, forKey: .type)
            }
        }
    }

    struct Target: Codable {
        let value: PreparedStepTarget

        init(value: PreparedStepTarget) { self.value = value }

        private enum CodingKeys: String, CodingKey {
            case type, minWatts, maxWatts, minSecondsPerKilometer, maxSecondsPerKilometer, minBeatsPerMinute, maxBeatsPerMinute
        }
        private enum Kind: String, Codable { case power, pace, heartRate, none }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            func number(_ key: CodingKeys) throws -> Double { try container.decode(Double.self, forKey: key) }
            switch try container.decode(Kind.self, forKey: .type) {
            case .power: value = .power(minWatts: try number(.minWatts), maxWatts: try number(.maxWatts))
            case .pace:
                value = .pace(
                    minSecondsPerKilometer: try number(.minSecondsPerKilometer), maxSecondsPerKilometer: try number(.maxSecondsPerKilometer)
                )
            case .heartRate:
                value = .heartRate(minBeatsPerMinute: try number(.minBeatsPerMinute), maxBeatsPerMinute: try number(.maxBeatsPerMinute))
            case .none: value = .none
            }
        }

        func encode(to encoder: any Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            switch value {
            case let .power(low, high):
                try container.encode(Kind.power, forKey: .type)
                try container.encode(low, forKey: .minWatts)
                try container.encode(high, forKey: .maxWatts)
            case let .pace(low, high):
                try container.encode(Kind.pace, forKey: .type)
                try container.encode(low, forKey: .minSecondsPerKilometer)
                try container.encode(high, forKey: .maxSecondsPerKilometer)
            case let .heartRate(low, high):
                try container.encode(Kind.heartRate, forKey: .type)
                try container.encode(low, forKey: .minBeatsPerMinute)
                try container.encode(high, forKey: .maxBeatsPerMinute)
            case .none:
                try container.encode(Kind.none, forKey: .type)
            }
        }
    }
}
