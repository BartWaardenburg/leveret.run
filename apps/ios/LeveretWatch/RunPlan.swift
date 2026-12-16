import Foundation
import LeveretAPI
import LeveretCore

/// The run that the runner starts: a prepared run from the server, or a run without steps.
struct RunPlan: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    /// The identifier of the prepared run, or `nil` for a run without steps.
    let preparedRunId: String?
    let family: RecordingFamily?
    let steps: [PreparedStep]

    /// A run without steps. The recording has no step events.
    static let unstructured = RunPlan(id: "unstructured", name: "Run", preparedRunId: nil, family: nil, steps: [])

    /// Converts a prepared run of the API into the types of LeveretCore.
    init(_ run: Components.Schemas.PreparedRun) {
        id = run.id
        name = run.name
        preparedRunId = run.id
        family = run.family.flatMap { RecordingFamily(rawValue: $0.rawValue) }
        steps = run.steps.map(Self.step)
    }

    private init(id: String, name: String, preparedRunId: String?, family: RecordingFamily?, steps: [PreparedStep]) {
        self.id = id
        self.name = name
        self.preparedRunId = preparedRunId
        self.family = family
        self.steps = steps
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
