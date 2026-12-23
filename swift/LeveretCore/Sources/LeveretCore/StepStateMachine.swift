import Foundation

/// Role of a compiled step in a prepared run.
public enum PreparedStepKind: String, Hashable, Sendable, Codable {
    case warmUp
    case work
    case recovery
    case coolDown
}

/// Condition that ends a compiled step.
public enum PreparedStepEnd: Hashable, Sendable, Codable {
    case time(seconds: Double)
    case distance(meters: Double)
    case button
}

/// Absolute intensity target of a compiled step.
public enum PreparedStepTarget: Hashable, Sendable, Codable {
    case power(minWatts: Double, maxWatts: Double)
    case pace(minSecondsPerKilometer: Double, maxSecondsPerKilometer: Double)
    case heartRate(minBeatsPerMinute: Double, maxBeatsPerMinute: Double)
    case none
}

/// One flat compiled step from a `PreparedRun`.
public struct PreparedStep: Hashable, Sendable, Codable {
    public let name: String
    public let kind: PreparedStepKind
    public let end: PreparedStepEnd
    public let target: PreparedStepTarget

    public init(name: String, kind: PreparedStepKind, end: PreparedStepEnd, target: PreparedStepTarget) {
        self.name = name
        self.kind = kind
        self.end = end
        self.target = target
    }
}

/// One 1 Hz sensor and button sample fed into the step state machine.
///
/// `elapsedSec` is monotonic moving seconds, and `buttonPressed` is edge-triggered
/// (true only on the tick when the runner pressed the lap/advance button, not held).
/// A press ends the active step, also a step that ends by time or by distance. A press in the first
/// `StepStateMachine.lateButtonSeconds` after an automatic end does nothing.
public struct StepSample: Hashable, Sendable, Codable {
    public let elapsedSec: Double
    public let distanceM: Double
    public let powerW: Double?
    public let buttonPressed: Bool

    public init(elapsedSec: Double, distanceM: Double, powerW: Double?, buttonPressed: Bool) {
        self.elapsedSec = elapsedSec
        self.distanceM = distanceM
        self.powerW = powerW
        self.buttonPressed = buttonPressed
    }
}

/// Runner status relative to the active step's target range.
public enum TargetZoneStatus: String, Hashable, Sendable, Codable {
    case under
    case inTarget = "in-target"
    case over
    case none
}

/// Remaining extent of the active step.
public enum StepRemaining: Hashable, Sendable {
    case seconds(Double)
    case meters(Double)
    case open
}

/// Lifecycle event emitted on step or workout transitions.
public enum StepEvent: Hashable, Sendable {
    case stepStarted(stepIndex: Int, stepName: String, elapsedSec: Double)
    case stepCompleted(stepIndex: Int, stepName: String, elapsedSec: Double)
    case workoutCompleted(elapsedSec: Double)
}

/// Execution phase of the step state machine.
public enum StepMachineStatus: String, Hashable, Sendable, Codable {
    case idle
    case active
    case completed
}

/// Immutable state of the step state machine between samples.
public struct StepMachineState: Hashable, Sendable {
    public let status: StepMachineStatus
    public let activeStepIndex: Int?
    public let stepStartElapsedSec: Double
    public let stepStartDistanceM: Double
    /// Moment at which the step before the active step reached its own end. It is nil after a press.
    public internal(set) var autoEndElapsedSec: Double?
    public let zoneStatus: TargetZoneStatus
    public let remaining: StepRemaining?

    public init(
        status: StepMachineStatus,
        activeStepIndex: Int?,
        stepStartElapsedSec: Double,
        stepStartDistanceM: Double,
        autoEndElapsedSec: Double? = nil,
        zoneStatus: TargetZoneStatus,
        remaining: StepRemaining?
    ) {
        self.status = status
        self.activeStepIndex = activeStepIndex
        self.stepStartElapsedSec = stepStartElapsedSec
        self.stepStartDistanceM = stepStartDistanceM
        self.autoEndElapsedSec = autoEndElapsedSec
        self.zoneStatus = zoneStatus
        self.remaining = remaining
    }
}

/// Output of advancing the step state machine by one sample.
public struct StepTransitionResult: Hashable, Sendable {
    public let state: StepMachineState
    public let events: [StepEvent]

    public init(state: StepMachineState, events: [StepEvent]) {
        self.state = state
        self.events = events
    }
}

/// Pure deterministic step state machine matching `packages/workouts/src/StepMachine.ts`.
public enum StepStateMachine {
    /// Seconds after an automatic step end in which a press does nothing. The runner pressed for the step
    /// that just ended, so the press must not end the new step.
    public static let lateButtonSeconds = 2.0

    /// Creates the initial state for a list of prepared steps.
    public static func initialState(for steps: [PreparedStep]) -> StepMachineState {
        StepMachineState(
            status: steps.isEmpty ? .completed : .idle,
            activeStepIndex: nil,
            stepStartElapsedSec: 0,
            stepStartDistanceM: 0,
            zoneStatus: .none,
            remaining: nil
        )
    }

    /// Advances the step state machine by one 1 Hz sample.
    public static func advance(
        state: StepMachineState,
        steps: [PreparedStep],
        sample: StepSample
    ) -> StepTransitionResult {
        if state.status == .completed || !sample.elapsedSec.isFinite || !sample.distanceM.isFinite {
            return StepTransitionResult(state: state, events: [])
        }

        var events: [StepEvent] = []
        var stepIndex: Int
        var stepStartElapsedSec: Double
        var stepStartDistanceM: Double
        var autoEndElapsedSec = state.autoEndElapsedSec

        if state.status == .idle {
            guard let firstStep = steps.first else {
                events.append(.workoutCompleted(elapsedSec: sample.elapsedSec))
                return StepTransitionResult(
                    state: StepMachineState(
                        status: .completed,
                        activeStepIndex: nil,
                        stepStartElapsedSec: sample.elapsedSec,
                        stepStartDistanceM: sample.distanceM,
                        zoneStatus: .none,
                        remaining: nil
                    ),
                    events: events
                )
            }
            stepIndex = 0
            stepStartElapsedSec = sample.elapsedSec
            stepStartDistanceM = sample.distanceM
            events.append(.stepStarted(stepIndex: 0, stepName: firstStep.name, elapsedSec: sample.elapsedSec))
        } else {
            guard let currentIndex = state.activeStepIndex else {
                return StepTransitionResult(
                    state: StepMachineState(
                        status: .completed,
                        activeStepIndex: nil,
                        stepStartElapsedSec: state.stepStartElapsedSec,
                        stepStartDistanceM: state.stepStartDistanceM,
                        zoneStatus: .none,
                        remaining: nil
                    ),
                    events: []
                )
            }
            stepIndex = currentIndex
            stepStartElapsedSec = state.stepStartElapsedSec
            stepStartDistanceM = state.stepStartDistanceM
        }

        // A press counts for the step that was active at the press: when that step reaches its own end on
        // the same sample, the press does not end the next step too.
        // The same holds for a press on the first samples after such an end.
        var buttonConsumed = autoEndElapsedSec.map { sample.elapsedSec - $0 <= lateButtonSeconds } ?? false

        stepLoop: while stepIndex < steps.count {
            let step = steps[stepIndex]

            switch step.end {
            case let .time(seconds) where sample.elapsedSec - stepStartElapsedSec >= seconds:
                stepStartElapsedSec += seconds
                stepStartDistanceM = sample.distanceM
                autoEndElapsedSec = sample.elapsedSec
            case let .distance(meters) where sample.distanceM - stepStartDistanceM >= meters:
                stepStartDistanceM += meters
                stepStartElapsedSec = sample.elapsedSec
                autoEndElapsedSec = sample.elapsedSec
            case .time, .distance, .button:
                guard sample.buttonPressed, !buttonConsumed else { break stepLoop }
                stepStartElapsedSec = sample.elapsedSec
                stepStartDistanceM = sample.distanceM
                autoEndElapsedSec = nil
            }
            buttonConsumed = true

            events.append(.stepCompleted(stepIndex: stepIndex, stepName: step.name, elapsedSec: sample.elapsedSec))
            stepIndex += 1

            if stepIndex >= steps.count {
                events.append(.workoutCompleted(elapsedSec: sample.elapsedSec))
                return StepTransitionResult(
                    state: StepMachineState(
                        status: .completed,
                        activeStepIndex: nil,
                        stepStartElapsedSec: stepStartElapsedSec,
                        stepStartDistanceM: stepStartDistanceM,
                        zoneStatus: .none,
                        remaining: nil
                    ),
                    events: events
                )
            }

            let nextStep = steps[stepIndex]
            events.append(.stepStarted(stepIndex: stepIndex, stepName: nextStep.name, elapsedSec: sample.elapsedSec))
        }

        guard stepIndex < steps.count else {
            return StepTransitionResult(
                state: StepMachineState(
                    status: .completed,
                    activeStepIndex: nil,
                    stepStartElapsedSec: stepStartElapsedSec,
                    stepStartDistanceM: stepStartDistanceM,
                    zoneStatus: .none,
                    remaining: nil
                ),
                events: events
            )
        }

        let activeStep = steps[stepIndex]
        return StepTransitionResult(
            state: StepMachineState(
                status: .active,
                activeStepIndex: stepIndex,
                stepStartElapsedSec: stepStartElapsedSec,
                stepStartDistanceM: stepStartDistanceM,
                autoEndElapsedSec: autoEndElapsedSec,
                zoneStatus: evaluateZoneStatus(target: activeStep.target, powerW: sample.powerW),
                remaining: computeRemaining(
                    step: activeStep,
                    sample: sample,
                    stepStartElapsedSec: stepStartElapsedSec,
                    stepStartDistanceM: stepStartDistanceM
                )
            ),
            events: events
        )
    }

    private static func evaluateZoneStatus(target: PreparedStepTarget, powerW: Double?) -> TargetZoneStatus {
        guard case let .power(minWatts, maxWatts) = target else {
            return .none
        }
        guard let power = powerW, power.isFinite else {
            return .none
        }
        if power < minWatts {
            return .under
        }
        if power > maxWatts {
            return .over
        }
        return .inTarget
    }

    private static func computeRemaining(
        step: PreparedStep,
        sample: StepSample,
        stepStartElapsedSec: Double,
        stepStartDistanceM: Double
    ) -> StepRemaining {
        switch step.end {
        case let .time(seconds):
            return .seconds(max(0, seconds - (sample.elapsedSec - stepStartElapsedSec)))
        case let .distance(meters):
            return .meters(max(0, meters - (sample.distanceM - stepStartDistanceM)))
        case .button:
            return .open
        }
    }
}
