import Foundation
import LeveretAPI
import LeveretCore

/// The run that the runner starts: a prepared run from the server, a free run, or a race.
struct RunPlan: Identifiable, Hashable, Sendable {
    /// The kind of run. It sets the layout of the live screen.
    enum Kind: Hashable, Sendable {
        /// A prepared run with steps from the server.
        case prepared
        /// A run without steps.
        case free
        /// A half marathon against a goal time. The live screen shows the race projection.
        case race
    }

    let id: String
    let name: String
    let kind: Kind
    /// The identifier of the prepared run, or `nil` for a run without steps.
    let preparedRunId: String?
    let family: RecordingFamily?
    private(set) var steps: [PreparedStep]
    /// The calendar day of a prepared run as `yyyy-MM-dd`, or `nil` for a run without a day.
    var date: String?
    /// The route of a prepared run. The file of the route can be missing on the watch.
    var route: WatchRouteFile?
    /// The source of the critical power behind the power targets, from the document of the steps. `nil` when it is not known.
    private var cpSource: RecordingPowerSource?
    /// `true` when the server sent the run without its power targets, because the runner has no critical power.
    private var powerTargetsOff = false
    /// The totals that the server planned, or `nil` when it sent none.
    private var serverSeconds: Double?
    private var serverDistanceM: Double?

    /// A run without steps. The recording has no step events.
    static let unstructured = RunPlan(id: "unstructured", name: "Open run", kind: .free, preparedRunId: nil, family: nil, steps: [])

    /// A half marathon race without steps. The recording has no step events.
    static let halfMarathon = RunPlan(
        id: "half-marathon",
        name: "Half marathon",
        kind: .race,
        preparedRunId: nil,
        family: nil,
        steps: []
    )

    /// The runs of a document of the server, each with the source of the critical power of that document.
    static func runs(of document: Components.Schemas.PreparedRunSet) -> [RunPlan] {
        let source = document.cpSource.flatMap { RecordingPowerSource(rawValue: $0.rawValue) }
        return document.runs.map { RunPlan($0, cpSource: source) }
    }

    /// Converts a prepared run of the API into the types of LeveretCore.
    ///
    /// Each step gets numbers that the recorder can use, so a bad document cannot stop a run.
    private init(_ run: Components.Schemas.PreparedRunV2, cpSource: RecordingPowerSource?) {
        id = run.id
        name = run.name
        kind = .prepared
        preparedRunId = run.id
        family = run.family.flatMap { RecordingFamily(rawValue: $0.rawValue) }
        steps = run.steps.map { Self.step($0).bounded }
        date = run.date
        if let routeId = run.routeId, let hash = run.routeHash {
            route = WatchRouteFile(routeId: routeId, hash: hash)
        }
        self.cpSource = cpSource
        powerTargetsOff = run.powerTargetsOff ?? false
        serverSeconds = run.plannedSeconds
        serverDistanceM = run.plannedDistanceM
    }

    /// The plan of a run that stopped without a finish, from the header of its journal.
    ///
    /// A journal of an older build has no name. It takes the name of an open run. The race name matches
    /// in any case, because an older build wrote `Half Marathon`.
    ///
    /// With `hidesNames` the plan has no workout name and no route, because the iPhone has no account.
    init(interrupted run: InterruptedRun, hidesNames: Bool = false) {
        let name = run.name ?? Self.unstructured.name
        let kind: Kind
        if !run.steps.isEmpty || run.identity.preparedRunId != nil {
            kind = .prepared
        } else if name.caseInsensitiveCompare(Self.halfMarathon.name) == .orderedSame {
            kind = .race
        } else {
            kind = .free
        }
        self.init(
            id: run.identity.runId,
            name: hidesNames ? "Run" : name,
            kind: kind,
            preparedRunId: run.identity.preparedRunId,
            family: run.identity.family,
            steps: run.steps
        )
        route = hidesNames ? nil : run.route
    }

    private init(
        id: String,
        name: String,
        kind: Kind,
        preparedRunId: String?,
        family: RecordingFamily?,
        steps: [PreparedStep]
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.preparedRunId = preparedRunId
        self.family = family
        self.steps = steps
    }

    /// This plan with other steps.
    func with(steps: [PreparedStep]) -> RunPlan {
        var plan = self
        plan.steps = steps
        return plan
    }

    /// The steps of this plan for a run that records the power of `source`. See ``PowerTargetCheck``.
    func targetCheck(recording source: RecordingPowerSource) -> PowerTargetCheck {
        PowerTargetCheck(steps: steps, recording: source, criticalPowerSource: cpSource, serverDroppedTargets: powerTargetsOff)
    }

    /// The title of a step on the live screens.
    ///
    /// The server gives the work steps of a workout one count, such as `Rep 2 / 5`, when two of them share a name. A plan
    /// of an older server counts the steps of each repeat, such as `Work 1 of 2`. The title drops that count, see
    /// ``namesWithoutRepeatCounts``, and uses the rule of `nameReps` in `packages/workouts/src/Compiler.ts`.
    func stepTitle(_ index: Int) -> String {
        guard steps.indices.contains(index) else { return name }
        let names = namesWithoutRepeatCounts
        let work = steps.indices.filter { steps[$0].kind == .work }
        guard let place = work.firstIndex(of: index), Set(work.map { names[$0] }).count < work.count else { return names[index] }
        return "Rep \(place + 1) / \(work.count)"
    }

    /// The step names without the counts that an older server gave to a repeat.
    ///
    /// That server wrote out a repeat of `Work` and `Float` as `Work 1 of 2`, `Float 1 of 2`, `Work 2 of 2`, `Float 2 of 2`.
    /// Only this full pattern, with the same steps in each round, loses its counts. A runner can also name a single step
    /// `Hill 1 of 2`, and that name stays. A repeat of one step looks the same as such names, so it keeps its counts.
    private var namesWithoutRepeatCounts: [String] {
        var names = steps.map(\.name)
        let counts = names.map(RepeatCount.init)
        var start = 0
        while start < steps.count {
            guard let first = counts[start], first.round == 1, first.rounds > 1, first.rounds <= steps.count else {
                start += 1
                continue
            }
            let length = counts[start...].prefix { $0?.round == 1 && $0?.rounds == first.rounds }.count
            let block = start..<(start + length * first.rounds)
            let isRepeat = length > 1 && block.upperBound <= steps.count && block.allSatisfy { index in
                let (round, place) = (index - start).quotientAndRemainder(dividingBy: length)
                let (step, first) = (steps[index], steps[start + place])
                return counts[index] == counts[start + place]?.inRound(round + 1)
                    && step.kind == first.kind && step.end == first.end && step.target == first.target
            }
            guard isRepeat else {
                start += length
                continue
            }
            for index in block { names[index] = counts[index]?.name ?? names[index] }
            start = block.upperBound
        }
        return names
    }

    /// A step name with the count of an older server, such as `Work 1 of 2`.
    private struct RepeatCount: Equatable {
        let name: String
        let round: Int
        let rounds: Int

        init?(_ text: String) {
            guard let match = text.wholeMatch(of: /(.+)\ (\d+) of (\d+)/), let round = Int(match.2), let rounds = Int(match.3) else { return nil }
            self.init(name: String(match.1), round: round, rounds: rounds)
        }

        private init(name: String, round: Int, rounds: Int) {
            self.name = name
            self.round = round
            self.rounds = rounds
        }

        func inRound(_ round: Int) -> RepeatCount { RepeatCount(name: name, round: round, rounds: rounds) }
    }

    /// The planned seconds of each step, for the width of the blocks in the workout strip.
    ///
    /// A distance step counts 4 m/s, and a button step counts 60 seconds.
    var stripSeconds: [Double] {
        steps.map { step in
            switch step.end {
            case let .time(seconds): return seconds
            case let .distance(meters): return meters / 4
            case .button: return 60
            }
        }
    }

    /// The planned time or distance, such as `25 min` or `18.0 km`, or `nil` for a run without steps.
    ///
    /// A run without totals of the server gets the sum of ``stripSeconds``.
    func plannedText(in display: WatchDisplay) -> String? {
        if let minutes = serverSeconds.flatMap({ WatchNumber.whole($0 / 60) }) { return "\(minutes) min" }
        if let meters = serverDistanceM, meters.isFinite, meters > 0, meters <= PreparedStep.maximumMeters {
            return "\(display.distanceText(meters, decimals: 1)) \(display.unit.symbol)"
        }
        guard !steps.isEmpty else { return nil }
        return "\(WatchNumber.text(stripSeconds.reduce(0, +) / 60)) min"
    }

    private static func step(_ step: Components.Schemas.PreparedStep) -> PreparedStep {
        let kind: PreparedStepKind
        switch step.kind {
        case .warmUp: kind = .warmUp
        case .work: kind = .work
        case .recovery: kind = .recovery
        case .coolDown: kind = .coolDown
        }
        let end: PreparedStepEnd
        switch step.end {
        case let .TimeEnd(value): end = .time(seconds: value.seconds)
        case let .DistanceEnd(value): end = .distance(meters: value.meters)
        case .ButtonEnd: end = .button
        }
        let target: PreparedStepTarget
        switch step.target {
        case let .PowerTarget(value):
            target = .power(minWatts: value.minWatts, maxWatts: value.maxWatts)
        case let .PaceTarget(value):
            target = .pace(
                minSecondsPerKilometer: value.minSecondsPerKilometer,
                maxSecondsPerKilometer: value.maxSecondsPerKilometer
            )
        case let .HeartRateTarget(value):
            target = .heartRate(minBeatsPerMinute: value.minBeatsPerMinute, maxBeatsPerMinute: value.maxBeatsPerMinute)
        case .NoTarget:
            target = .none
        }
        return PreparedStep(name: step.name, kind: kind, end: end, target: target)
    }
}
