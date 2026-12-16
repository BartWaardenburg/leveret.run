import Foundation
import LeveretCore
import Testing

/// Shared test vector file also executed by `packages/workouts/test/`.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/step-state-machine.json")

private struct VectorFile: Decodable {
    let version: Int
    let cases: [VectorCase]
}

private struct VectorCase: Decodable {
    let name: String
    let run: VectorRun
    let ticks: [VectorTick]
}

private struct VectorRun: Decodable {
    let version: Int
    let id: String
    let name: String
    let date: String
    let steps: [VectorStep]
}

private struct VectorStep: Decodable {
    let name: String
    let kind: PreparedStepKind
    let end: VectorStepEnd
    let target: VectorStepTarget

    func toPreparedStep() -> PreparedStep {
        PreparedStep(name: name, kind: kind, end: end.value, target: target.value)
    }
}

private struct VectorStepEnd: Decodable {
    let value: PreparedStepEnd

    private enum CodingKeys: String, CodingKey {
        case type
        case seconds
        case meters
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "time":
            self.value = .time(seconds: try container.decode(Double.self, forKey: .seconds))
        case "distance":
            self.value = .distance(meters: try container.decode(Double.self, forKey: .meters))
        case "button":
            self.value = .button
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unknown step end type: \(type)"
            )
        }
    }
}

private struct VectorStepTarget: Decodable {
    let value: PreparedStepTarget

    private enum CodingKeys: String, CodingKey {
        case type
        case minWatts
        case maxWatts
        case minSecondsPerKilometer
        case maxSecondsPerKilometer
        case minBeatsPerMinute
        case maxBeatsPerMinute
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "power":
            self.value = .power(
                minWatts: try container.decode(Double.self, forKey: .minWatts),
                maxWatts: try container.decode(Double.self, forKey: .maxWatts)
            )
        case "pace":
            self.value = .pace(
                minSecondsPerKilometer: try container.decode(Double.self, forKey: .minSecondsPerKilometer),
                maxSecondsPerKilometer: try container.decode(Double.self, forKey: .maxSecondsPerKilometer)
            )
        case "heartRate":
            self.value = .heartRate(
                minBeatsPerMinute: try container.decode(Double.self, forKey: .minBeatsPerMinute),
                maxBeatsPerMinute: try container.decode(Double.self, forKey: .maxBeatsPerMinute)
            )
        case "none":
            self.value = .none
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unknown step target type: \(type)"
            )
        }
    }
}

private struct VectorRemaining: Decodable {
    let value: StepRemaining

    private enum CodingKeys: String, CodingKey {
        case type
        case value
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "seconds":
            self.value = .seconds(try container.decode(Double.self, forKey: .value))
        case "meters":
            self.value = .meters(try container.decode(Double.self, forKey: .value))
        case "open":
            self.value = .open
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unknown remaining type: \(type)"
            )
        }
    }
}

private struct VectorEvent: Decodable {
    let value: StepEvent

    private enum CodingKeys: String, CodingKey {
        case type
        case stepIndex
        case stepName
        case elapsedSec
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "StepStarted":
            self.value = .stepStarted(
                stepIndex: try container.decode(Int.self, forKey: .stepIndex),
                stepName: try container.decode(String.self, forKey: .stepName),
                elapsedSec: try container.decode(Double.self, forKey: .elapsedSec)
            )
        case "StepCompleted":
            self.value = .stepCompleted(
                stepIndex: try container.decode(Int.self, forKey: .stepIndex),
                stepName: try container.decode(String.self, forKey: .stepName),
                elapsedSec: try container.decode(Double.self, forKey: .elapsedSec)
            )
        case "WorkoutCompleted":
            self.value = .workoutCompleted(
                elapsedSec: try container.decode(Double.self, forKey: .elapsedSec)
            )
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unknown event type: \(type)"
            )
        }
    }
}

private struct VectorExpected: Decodable {
    let status: StepMachineStatus
    let activeStepIndex: Int?
    let zoneStatus: TargetZoneStatus
    let remaining: VectorRemaining?
    let events: [VectorEvent]
}

private struct VectorTick: Decodable {
    let sample: StepSample
    let expected: VectorExpected
}

@Test func stepStateMachineMatchesSharedVectors() throws {
    let data = try Data(contentsOf: vectorURL)
    let file = try JSONDecoder().decode(VectorFile.self, from: data)
    #expect(file.version == 1)
    #expect(!file.cases.isEmpty)

    for vectorCase in file.cases {
        let steps = vectorCase.run.steps.map { $0.toPreparedStep() }
        var state = StepStateMachine.initialState(for: steps)

        for (tickIndex, tick) in vectorCase.ticks.enumerated() {
            let result = StepStateMachine.advance(state: state, steps: steps, sample: tick.sample)
            state = result.state

            #expect(
                state.status == tick.expected.status,
                "Case \(vectorCase.name) tick \(tickIndex): status mismatch"
            )
            #expect(
                state.activeStepIndex == tick.expected.activeStepIndex,
                "Case \(vectorCase.name) tick \(tickIndex): activeStepIndex mismatch"
            )
            #expect(
                state.zoneStatus == tick.expected.zoneStatus,
                "Case \(vectorCase.name) tick \(tickIndex): zoneStatus mismatch"
            )
            #expect(
                state.remaining == tick.expected.remaining?.value,
                "Case \(vectorCase.name) tick \(tickIndex): remaining mismatch"
            )
            #expect(
                result.events == tick.expected.events.map(\.value),
                "Case \(vectorCase.name) tick \(tickIndex): events mismatch"
            )
        }
    }
}

@Test func emptyWorkoutStartsCompleted() {
    let initial = StepStateMachine.initialState(for: [])
    #expect(initial.status == .completed)
    #expect(initial.activeStepIndex == nil)
    let next = StepStateMachine.advance(
        state: initial,
        steps: [],
        sample: StepSample(elapsedSec: 0, distanceM: 0, powerW: 200, buttonPressed: false)
    )
    #expect(next.state.status == .completed)
    #expect(next.events.isEmpty)
}

@Test func nonFiniteSamplesLeaveMachineUnchanged() {
    let steps = [
        PreparedStep(
            name: "Warm-up",
            kind: .warmUp,
            end: .time(seconds: 600),
            target: .power(minWatts: 200, maxWatts: 240)
        ),
        PreparedStep(
            name: "Rep",
            kind: .work,
            end: .distance(meters: 800),
            target: .power(minWatts: 300, maxWatts: 320)
        ),
    ]
    let started = StepStateMachine.advance(
        state: StepStateMachine.initialState(for: steps),
        steps: steps,
        sample: StepSample(elapsedSec: 0, distanceM: 0, powerW: 220, buttonPressed: false)
    )
    #expect(started.state.status == .active)
    #expect(started.state.activeStepIndex == 0)

    let nanTick = StepStateMachine.advance(
        state: started.state,
        steps: steps,
        sample: StepSample(elapsedSec: .nan, distanceM: .nan, powerW: 220, buttonPressed: false)
    )
    #expect(nanTick.state == started.state)
    #expect(nanTick.events.isEmpty)

    let infTick = StepStateMachine.advance(
        state: started.state,
        steps: steps,
        sample: StepSample(elapsedSec: .infinity, distanceM: 100, powerW: 220, buttonPressed: false)
    )
    #expect(infTick.state == started.state)
    #expect(infTick.events.isEmpty)
}
