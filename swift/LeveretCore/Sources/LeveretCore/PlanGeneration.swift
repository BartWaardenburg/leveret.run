import Foundation

// The Codable copies of the documents in `packages/contract/src/Generation.ts`.

/// One workout that the server suggests for a day, from `WorkoutCandidate`.
public struct WorkoutCandidate: Codable, Hashable, Sendable, Identifiable {
    public var source: WorkoutSource
    public var workout: WorkoutTitle
    /// The steps with absolute targets. Empty without a critical power.
    @WireSteps public var steps: [PreparedStep]
    public var totals: PlannedTotals

    public var id: WorkoutSource { source }

    public init(source: WorkoutSource, workout: WorkoutTitle, steps: [PreparedStep] = [], totals: PlannedTotals = PlannedTotals()) {
        self.source = source
        self.workout = workout
        self.steps = steps
        self.totals = totals
    }
}

/// The response of `POST /workouts/today`, from `TodaySuggestionDocument`.
public struct TodaySuggestions: Codable, Hashable, Sendable {
    /// The day as `yyyy-MM-dd`.
    public var date: String
    /// The workouts for the day, the best one first. Empty when a day of rest fits better.
    public var candidates: [WorkoutCandidate]
    /// The planned and the recorded runs that the server could not read.
    public var unreadableIds: [String]?

    public init(date: String, candidates: [WorkoutCandidate], unreadableIds: [String]? = nil) {
        self.date = date
        self.candidates = candidates
        self.unreadableIds = unreadableIds
    }
}

/// The reason that the server makes no plan, from `PlanRefusedError`.
public enum PlanRefusal: String, Codable, Hashable, Sendable, CaseIterable {
    case noGoal = "no-goal"
    case raceInPast = "race-in-past"
    case raceTooFar = "race-too-far"
    case noCp = "no-cp"
    case invalidDate = "invalid-date"

    /// The reason for a person.
    public var title: String {
        switch self {
        case .noGoal: "No goal race"
        case .raceInPast: "Race date in the past"
        case .raceTooFar: "Race more than 52 weeks away"
        case .noCp: "No CP"
        case .invalidDate: "Invalid date in the plan"
        }
    }
}

/// What a generation changes in one week, from `PlanWeekDiff`.
public struct PlanWeekDiff: Codable, Hashable, Sendable, Identifiable {
    /// The Monday of the week as `yyyy-MM-dd`.
    public var weekStart: String
    public var phase: PlanPhase
    public var loadBefore: Double
    public var loadAfter: Double
    public var longKmBefore: Double
    public var longKmAfter: Double
    public var runsBefore: Int
    public var runsAfter: Int
    /// The scheduled runs that the generation does not touch.
    public var kept: Int
    /// The change of the fitness in this week with the plan, in points.
    public var fitnessRise: Double

    public var id: String { weekStart }

    public init(
        weekStart: String, phase: PlanPhase, loadBefore: Double, loadAfter: Double, longKmBefore: Double, longKmAfter: Double,
        runsBefore: Int, runsAfter: Int, kept: Int, fitnessRise: Double
    ) {
        self.weekStart = weekStart
        self.phase = phase
        self.loadBefore = loadBefore
        self.loadAfter = loadAfter
        self.longKmBefore = longKmBefore
        self.longKmAfter = longKmAfter
        self.runsBefore = runsBefore
        self.runsAfter = runsAfter
        self.kept = kept
        self.fitnessRise = fitnessRise
    }
}

/// A run of the plan in the difference of a generation, from `PlanRun`.
public struct PlanRun: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var date: String
    public var name: String

    public init(id: String, date: String, name: String) {
        self.id = id
        self.date = date
        self.name = name
    }
}

/// A run that keeps its identifier and gets another day or workout, from `PlanRunChange`.
public struct PlanRunChange: Codable, Hashable, Sendable {
    public var before: PlanRun
    public var after: PlanRun

    public init(before: PlanRun, after: PlanRun) {
        self.before = before
        self.after = after
    }
}

/// The difference between the stored plan and the plan of the rules, from `GeneratePlanResponse`.
public struct GeneratedPlan: Codable, Hashable, Sendable {
    /// `true` after a write. A dry run writes nothing.
    public var applied: Bool
    /// The token that applies this difference. The server refuses it after a change of the difference.
    public var applyToken: String
    public var weeks: [PlanWeekDiff]
    public var added: [PlanRun]
    public var changed: [PlanRunChange]
    public var removed: [PlanRun]
    /// The plan with the new weeks.
    public var plan: TrainingPlan
    /// The planned and the recorded runs that the server could not read.
    public var unreadableIds: [String]?

    public init(
        applied: Bool, applyToken: String, weeks: [PlanWeekDiff], added: [PlanRun] = [], changed: [PlanRunChange] = [], removed: [PlanRun] = [],
        plan: TrainingPlan, unreadableIds: [String]? = nil
    ) {
        self.applied = applied
        self.applyToken = applyToken
        self.weeks = weeks
        self.added = added
        self.changed = changed
        self.removed = removed
        self.plan = plan
        self.unreadableIds = unreadableIds
    }

    /// `true` when the generation leaves each scheduled run as it is.
    public var changesNoRun: Bool { added.isEmpty && changed.isEmpty && removed.isEmpty }
}
