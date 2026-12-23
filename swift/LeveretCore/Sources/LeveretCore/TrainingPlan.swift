import Foundation

// The Codable copies of the plan documents in `packages/contract/src/Plan.ts`.
// A nullable field of the contract is an optional here and decodes from a missing key or from `null`.

/// The phase of one week of a training block, from `PlanPhase`.
public enum PlanPhase: String, Codable, Hashable, Sendable, CaseIterable {
    case base, build, peak, taper, race

    /// The name of the phase for a person.
    public var title: String { rawValue.capitalized }
}

/// The kind of a plan adaptation, from `PlanAdaptationKind`.
public enum PlanAdaptationKind: String, Codable, Hashable, Sendable, CaseIterable, Identifiable {
    case vacation
    case illness
    case missedWeek = "missed_week"
    case bRace = "b_race"

    public var id: String { rawValue }

    /// The name of the kind for a person.
    public var title: String {
        switch self {
        case .vacation: "Vacation"
        case .illness: "Illness"
        case .missedWeek: "Missed week"
        case .bRace: "B-race"
        }
    }
}

/// The goal race of a plan, from `GoalRace`.
public struct GoalRace: Codable, Hashable, Sendable {
    public var name: String
    /// The day as `yyyy-MM-dd`.
    public var date: String
    public var distanceKm: Double
    public var targetMinSec: Int
    public var targetMaxSec: Int

    public init(name: String, date: String, distanceKm: Double, targetMinSec: Int, targetMaxSec: Int) {
        self.name = name
        self.date = date
        self.distanceKm = distanceKm
        self.targetMinSec = targetMinSec
        self.targetMaxSec = targetMaxSec
    }

    /// The middle of the goal range in seconds, as the server reads the goal.
    public var targetSeconds: Double { Double(targetMinSec + targetMaxSec) / 2 }

    /// The title of a card about the goal race: `Goal` and the name, or `Goal` alone for a race without a name of its own.
    public var title: String {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty || name.lowercased() == "goal" ? "Goal" : "Goal: \(name)"
    }
}

/// One week of the training block, from `PlanBlockWeek`.
public struct PlanBlockWeek: Codable, Hashable, Sendable, Identifiable {
    public var weekNumber: Int
    /// The Monday of the week as `yyyy-MM-dd`.
    public var startDate: String
    public var phase: PlanPhase
    public var loadBudget: Double
    public var longRunKm: Double
    public var isDeload: Bool
    public var isBRace: Bool

    public var id: Int { weekNumber }

    public init(
        weekNumber: Int,
        startDate: String,
        phase: PlanPhase,
        loadBudget: Double,
        longRunKm: Double,
        isDeload: Bool = false,
        isBRace: Bool = false
    ) {
        self.weekNumber = weekNumber
        self.startDate = startDate
        self.phase = phase
        self.loadBudget = loadBudget
        self.longRunKm = longRunKm
        self.isDeload = isDeload
        self.isBRace = isBRace
    }
}

/// One applied adaptation, from `PlanAdaptation`.
public struct PlanAdaptation: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var kind: PlanAdaptationKind
    /// The first day as `yyyy-MM-dd`.
    public var startDate: String
    /// The last day as `yyyy-MM-dd`, inclusive.
    public var endDate: String
    /// The share of the normal training that stays possible, from 0 to 100.
    public var capacityPct: Double
    public var note: String?

    public init(id: String, kind: PlanAdaptationKind, startDate: String, endDate: String, capacityPct: Double, note: String? = nil) {
        self.id = id
        self.kind = kind
        self.startDate = startDate
        self.endDate = endDate
        self.capacityPct = capacityPct
        self.note = note
    }
}

/// The generation that made the plan, from `PlanGeneration`.
public struct PlanGeneration: Codable, Hashable, Sendable {
    /// `true` when a new generation fits the runner better, for example after a change of the goal race.
    public var stale: Bool

    public init(stale: Bool) { self.stale = stale }
}

/// The training plan of the runner, from `TrainingPlan`.
public struct TrainingPlan: Codable, Hashable, Sendable {
    public var goalRace: GoalRace?
    public var blockWeeks: [PlanBlockWeek]
    public var adaptations: [PlanAdaptation]
    /// The last change in milliseconds since 1970.
    public var updatedAt: Int64
    public var changeSeq: Int
    /// The number of the last change of the plan. A plan from an older cache has none.
    public var revision: Int?
    /// The last generation, or `nil` for a plan that no generation made.
    public var generation: PlanGeneration?

    public init(
        goalRace: GoalRace?, blockWeeks: [PlanBlockWeek], adaptations: [PlanAdaptation], updatedAt: Int64, changeSeq: Int,
        revision: Int? = nil, generation: PlanGeneration? = nil
    ) {
        self.goalRace = goalRace
        self.blockWeeks = blockWeeks
        self.adaptations = adaptations
        self.updatedAt = updatedAt
        self.changeSeq = changeSeq
        self.revision = revision
        self.generation = generation
    }

    /// `true` when this plan of the server can take the place of `stored`: no older revision replaces a newer one.
    public func replaces(_ stored: TrainingPlan?) -> Bool {
        guard let revision, let held = stored?.revision else { return true }
        return revision > held
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        goalRace = try container.decodeIfPresent(GoalRace.self, forKey: .goalRace)
        blockWeeks = try container.decode([PlanBlockWeek].self, forKey: .blockWeeks)
        adaptations = try container.decode([PlanAdaptation].self, forKey: .adaptations)
        updatedAt = try container.decode(Int64.self, forKey: .updatedAt)
        changeSeq = try container.decode(Int.self, forKey: .changeSeq)
        revision = try container.decodeIfPresent(Int.self, forKey: .revision)
        generation = try container.decodeIfPresent(PlanGeneration.self, forKey: .generation)
    }
}

/// The body of `PUT /plan`, from `PutTrainingPlanRequest`. A `nil` goal race encodes as JSON `null`.
public struct TrainingPlanUpdate: Encodable, Hashable, Sendable {
    public var goalRace: GoalRace?
    public var blockWeeks: [PlanBlockWeek]
    public var adaptations: [PlanAdaptation]
    /// The revision that the change starts from, or `nil` without a stored plan.
    public var baseRevision: Int?

    public init(goalRace: GoalRace?, blockWeeks: [PlanBlockWeek], adaptations: [PlanAdaptation], baseRevision: Int? = nil) {
        self.goalRace = goalRace
        self.blockWeeks = blockWeeks
        self.adaptations = adaptations
        self.baseRevision = baseRevision
    }

    /// The update that starts from `plan` with another goal race, or with other weeks and adaptations.
    ///
    /// Each write of the plan takes its base revision here. The value 0 writes only when the server has no plan.
    public init(changing plan: TrainingPlan?) {
        self.init(
            goalRace: plan?.goalRace, blockWeeks: plan?.blockWeeks ?? [], adaptations: plan?.adaptations ?? [],
            baseRevision: plan == nil ? 0 : plan?.revision
        )
    }

    /// `true` when `plan` has the values of this update.
    public func isStored(in plan: TrainingPlan) -> Bool {
        plan.goalRace == goalRace && plan.blockWeeks == blockWeeks && plan.adaptations == adaptations
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let goalRace {
            try container.encode(goalRace, forKey: .goalRace)
        } else {
            try container.encodeNil(forKey: .goalRace)
        }
        try container.encode(blockWeeks, forKey: .blockWeeks)
        try container.encode(adaptations, forKey: .adaptations)
        try container.encodeIfPresent(baseRevision, forKey: .baseRevision)
    }

    private enum CodingKeys: String, CodingKey {
        case goalRace, blockWeeks, adaptations, baseRevision
    }
}

/// The response of `GET /plan` and `PUT /plan`, from `TrainingPlanDocument`. A runner without a plan has a `nil` plan.
public struct TrainingPlanDocument: Codable, Hashable, Sendable {
    public var version: Int
    public var plan: TrainingPlan?

    public init(version: Int = 1, plan: TrainingPlan?) {
        self.version = version
        self.plan = plan
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        plan = try container.decodeIfPresent(TrainingPlan.self, forKey: .plan)
    }
}
