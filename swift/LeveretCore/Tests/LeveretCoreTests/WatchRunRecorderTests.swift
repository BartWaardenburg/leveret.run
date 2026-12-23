import Foundation
import LeveretCore
import Testing

private let identity = WatchRunIdentity(
    runId: "run-test-1",
    preparedRunId: "2026-12-16-intervals",
    family: .reps,
    powerSource: .pod,
    device: "Apple Watch",
    startedAt: 1_797_408_000_000
)

private let intervalSteps = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 3), target: .power(minWatts: 190, maxWatts: 220)),
    PreparedStep(name: "Rep 1", kind: .work, end: .distance(meters: 20), target: .power(minWatts: 300, maxWatts: 325)),
    PreparedStep(name: "Cool-down", kind: .coolDown, end: .button, target: .none),
]

/// Feeds one sample per second at 4 m/s with the power and the button presses of the arrays.
private func feed(
    _ recorder: inout WatchRunRecorder,
    seconds: Int,
    power: (Int) -> Double? = { _ in 200 },
    heartRate: (Int) -> Double? = { _ in 140 },
    pressAt: Set<Int> = []
) -> [StepEvent] {
    var events: [StepEvent] = []
    for second in 0..<seconds {
        events += recorder.record(
            WatchRunSample(
                elapsedSec: Double(second),
                distanceM: Double(second) * 4,
                powerW: power(second),
                heartRateBpm: heartRate(second),
                speedMps: 4,
                cadenceSpm: 176,
                altitudeM: 10,
                lat: 52.1,
                lon: 5.1,
                buttonPressed: pressAt.contains(second)
            )
        )
    }
    return events
}

@Test func timeAndDistanceStepsCloseOnTheTickThatEndsThem() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    let events = feed(&recorder, seconds: 10)

    #expect(events.contains(.stepCompleted(stepIndex: 0, stepName: "Warm-up", elapsedSec: 3)))
    #expect(events.contains(.stepStarted(stepIndex: 1, stepName: "Rep 1", elapsedSec: 3)))
    // Rep 1 starts at 12 m and ends at 32 m, so the sample at 8 s (32 m) ends it.
    #expect(events.contains(.stepCompleted(stepIndex: 1, stepName: "Rep 1", elapsedSec: 8)))
    #expect(recorder.activeStep?.name == "Cool-down")
    #expect(recorder.state.remaining == .open)

    let warmUp = try #require(recorder.completedSteps.first)
    #expect(warmUp.startedAtSec == 0)
    #expect(warmUp.endedAtSec == 3)
    #expect(warmUp.actualDistanceM == 12)
    #expect(warmUp.actualAvgPowerW == 200)
    #expect(warmUp.actualAvgHrBpm == 140)

    let rep = recorder.completedSteps[1]
    #expect(rep.startedAtSec == 3)
    #expect(rep.endedAtSec == 8)
    #expect(rep.actualDistanceM == 20)
}

@Test func aLapEndsATimedStepEarlyAndTheRecordingShowsIt() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    let events = feed(&recorder, seconds: 4, pressAt: [1, 3])
    #expect(events.contains(.stepCompleted(stepIndex: 0, stepName: "Warm-up", elapsedSec: 1)))
    #expect(events.contains(.stepCompleted(stepIndex: 1, stepName: "Rep 1", elapsedSec: 3)))
    #expect(recorder.activeStep?.name == "Cool-down")

    let steps = try recorder.finish().recording.header.stepEvents
    #expect(steps.map(\.endedAtSec) == [1, 3, 4])
    // The plan stays in the recording next to the real end, so a review sees that the step ended early.
    #expect(steps[0].plannedDurationSec == 3)
    #expect(steps[1].plannedDistanceM == 20)
}

@Test func aLapEndsTheLastStepOfTheWorkout() {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    let events = feed(&recorder, seconds: 13, pressAt: [12])
    #expect(events.contains(.stepCompleted(stepIndex: 2, stepName: "Cool-down", elapsedSec: 12)))
    #expect(events.contains(.workoutCompleted(elapsedSec: 12)))
    #expect(recorder.state.status == .completed)
    #expect(recorder.activeStep == nil)
    #expect(recorder.completedSteps.map(\.name) == ["Warm-up", "Rep 1", "Cool-down"])
    #expect(recorder.completedSteps[2].startedAtSec == 8)
    #expect(recorder.completedSteps[2].endedAtSec == 12)
}

@Test func lapsInAnOpenRunBecomeStepEvents() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: [])
    let events = feed(&recorder, seconds: 60, pressAt: [20, 50])
    #expect(events == [
        .stepCompleted(stepIndex: 0, stepName: "Lap 1", elapsedSec: 20),
        .stepStarted(stepIndex: 1, stepName: "Lap 2", elapsedSec: 20),
        .stepCompleted(stepIndex: 1, stepName: "Lap 2", elapsedSec: 50),
        .stepStarted(stepIndex: 2, stepName: "Lap 3", elapsedSec: 50),
    ])
    #expect(recorder.openLap == WatchOpenLap(number: 3, startedAtSec: 50, startDistanceM: 200))
    #expect(recorder.activeStep == nil)

    let finished = try recorder.finish()
    #expect(finished.steps.map(\.name) == ["Lap 1", "Lap 2", "Lap 3"])
    #expect(finished.steps.map(\.actualDistanceM) == [80, 120, 36])
    #expect(finished.recording.header.stepEvents.map(\.endedAtSec) == [20, 50, 60])
    #expect(finished.recording.header.stepEvents.allSatisfy { $0.target == .none && $0.plannedDurationSec == nil })
    #expect(finished.recording.header.stepEvents.map(\.isLap) == [true, true, true])
    #expect(try RecordingCodec.decode(finished.data).header.stepEvents.map(\.isLap) == [true, true, true])
}

/// The key is absent from a step of a plan, so a recording of a workout keeps its bytes.
@Test func aStepOfAPlanIsNoLap() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    _ = feed(&recorder, seconds: 13, pressAt: [12])
    let finished = try recorder.finish()
    #expect(finished.recording.header.stepEvents.allSatisfy { $0.isLap == nil })
    #expect(finished.data.range(of: Data("isLap".utf8)) == nil)
}

@Test func anOpenRunWithoutALapHasNoStepEvents() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: [])
    _ = feed(&recorder, seconds: 60)
    #expect(recorder.openLap == nil)
    let finished = try recorder.finish()
    #expect(finished.recording.header.stepEvents.isEmpty)
}

@Test func theLapPaceStartsAtTheLastPress() {
    let lap = WatchOpenLap(number: 2, startedAtSec: 100, startDistanceM: 400)
    #expect(lap.paceSecPerKm(elapsedSec: 110, distanceM: 440) == nil)
    #expect(lap.paceSecPerKm(elapsedSec: 130, distanceM: 500) == 300)
}

/// Records `seconds` samples at 4 m/s up to `fast`, and at 5 m/s from there. Returns the lap pace at the end.
private func lapPace(steps: [PreparedStep], seconds: Int, fastFrom fast: Int) -> Double? {
    var recorder = WatchRunRecorder(identity: identity, steps: steps)
    var splitter = DistanceSplitter()
    var distance = 0.0
    for second in 0...seconds {
        if second > 0 { distance += second > fast ? 5 : 4 }
        recorder.record(WatchRunSample(elapsedSec: Double(second), distanceM: distance))
        splitter.record(elapsedSec: Double(second), distanceM: distance, powerW: nil)
    }
    return recorder.lapPaceSecPerKm(elapsedSec: Double(seconds), distanceM: distance, splitter: splitter)
}

@Test func theLapPaceOfAStepIsThePaceOfThatStep() {
    let steps = [
        PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 100), target: .none),
        PreparedStep(name: "Rep 1 / 2", kind: .work, end: .distance(meters: 1000), target: .none),
    ]
    // The open kilometer holds 400 m of the warm-up at 4:10. The rep runs at 3:20.
    #expect(lapPace(steps: steps, seconds: 200, fastFrom: 100) == 200)
    #expect(lapPace(steps: steps, seconds: 105, fastFrom: 100) == nil)
}

@Test func theLapPaceOfALongStepIsThePaceOfTheOpenKilometer() {
    let steps = [
        PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 100), target: .none),
        PreparedStep(name: "Long", kind: .work, end: .time(seconds: 4800), target: .none),
    ]
    // 250 s at 4 m/s make the first kilometer. The next one runs at 5 m/s.
    #expect(lapPace(steps: steps, seconds: 300, fastFrom: 250) == 200)
    // Before the first whole kilometer in the step, the lap starts at the step and not in the warm-up.
    #expect(lapPace(steps: steps, seconds: 150, fastFrom: 100) == 200)
}

@Test func theLapPaceOfAnOpenRunIsThePaceOfTheOpenKilometer() {
    #expect(lapPace(steps: [], seconds: 300, fastFrom: 250) == 200)
}

@Test func averagesSkipDroppedPowerAndHeartRateSamples() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    _ = feed(
        &recorder,
        seconds: 4,
        power: { second in second == 1 ? nil : Double(180 + second * 10) },
        heartRate: { _ in nil }
    )
    let warmUp = try #require(recorder.completedSteps.first)
    // Samples 0 and 2 have power (180 W and 200 W). Sample 1 has none.
    #expect(warmUp.actualAvgPowerW == 190)
    #expect(warmUp.actualAvgHrBpm == nil)

    let finished = try recorder.finish()
    #expect(finished.recording.samples.powerW == [180, nil, 200, 210])
    #expect(finished.recording.samples.heartRateBpm == [nil, nil, nil, nil])
}

@Test func zoneStatusFollowsThePowerOfTheLastSample() {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    recorder.record(WatchRunSample(elapsedSec: 0, distanceM: 0, powerW: 150))
    #expect(recorder.state.zoneStatus == .under)
    recorder.record(WatchRunSample(elapsedSec: 1, distanceM: 4, powerW: 205))
    #expect(recorder.state.zoneStatus == .inTarget)
    recorder.record(WatchRunSample(elapsedSec: 2, distanceM: 8, powerW: 260))
    #expect(recorder.state.zoneStatus == .over)
    recorder.record(WatchRunSample(elapsedSec: 2.5, distanceM: 9, powerW: 100))
    #expect(recorder.sampleCount == 3)
    #expect(recorder.lastPowerW == 260)
}

@Test func ignoresRepeatedAndNonFiniteSeconds() {
    var recorder = WatchRunRecorder(identity: identity, steps: [])
    recorder.record(WatchRunSample(elapsedSec: 0, distanceM: 0))
    recorder.record(WatchRunSample(elapsedSec: 0.4, distanceM: 1))
    recorder.record(WatchRunSample(elapsedSec: .nan, distanceM: 1))
    recorder.record(WatchRunSample(elapsedSec: 1, distanceM: .infinity))
    recorder.record(WatchRunSample(elapsedSec: 1, distanceM: 4, powerW: .infinity))
    #expect(recorder.sampleCount == 2)
}

@Test func unstructuredRunHasNoStepsAndRoundTrips() throws {
    let unstructured = WatchRunIdentity(
        runId: "run-free",
        preparedRunId: nil,
        family: nil,
        powerSource: .watch,
        device: "Apple Watch",
        startedAt: 1_797_408_000_000
    )
    var recorder = WatchRunRecorder(identity: unstructured, steps: [])
    let events = feed(&recorder, seconds: 5)
    #expect(events.isEmpty)
    #expect(recorder.activeStep == nil)

    let finished = try recorder.finish()
    #expect(finished.steps.isEmpty)
    #expect(finished.recording.header.stepEvents.isEmpty)
    #expect(finished.recording.header.family == nil)
    let decoded = try RecordingCodec.decode(finished.data)
    #expect(decoded == finished.recording)

    let headerJSON = try JSONEncoder().encode(finished.recording.header)
    #expect(!String(decoding: headerJSON, as: UTF8.self).contains("family"))
}

@Test func finishClosesTheOpenStepAndRoundTripsThroughTheCodec() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: intervalSteps)
    _ = feed(&recorder, seconds: 11)
    #expect(recorder.completedSteps.count == 2)

    let finished = try recorder.finish()
    #expect(finished.steps.count == 3)
    let coolDown = finished.steps[2]
    #expect(coolDown.startedAtSec == 8)
    #expect(coolDown.endedAtSec == 11)
    #expect(coolDown.actualDistanceM == 8)

    let header = finished.recording.header
    #expect(header.runId == "run-test-1")
    #expect(header.preparedRunId == "2026-12-16-intervals")
    #expect(header.family == .reps)
    #expect(header.columns == WatchRunRecorder.columnNames)
    #expect(header.stepEvents == [
        RecordingStepEvent(
            stepIndex: 0, name: "Warm-up", kind: .warmUp, startedAtSec: 0, endedAtSec: 3,
            target: .power(minWatts: 190, maxWatts: 220), plannedDurationSec: 3
        ),
        RecordingStepEvent(
            stepIndex: 1, name: "Rep 1", kind: .work, startedAtSec: 3, endedAtSec: 8,
            target: .power(minWatts: 300, maxWatts: 325), plannedDistanceM: 20
        ),
        RecordingStepEvent(
            stepIndex: 2, name: "Cool-down", kind: .coolDown, startedAtSec: 8, endedAtSec: 11, target: .none
        ),
    ])

    let decoded = try RecordingCodec.decode(finished.data)
    #expect(decoded == finished.recording)
    #expect(decoded.samples.elapsedSec == Array(0..<11))
    #expect(decoded.samples.lat.allSatisfy { $0 == 52.1 })
    #expect(finished.sha256 == SHA256.hex(finished.data))
    #expect(finished.sha256.count == 64)

    recorder.record(WatchRunSample(elapsedSec: 20, distanceM: 80))
    let again = try recorder.finish()
    #expect(again == finished)
}

@Test func sha256MatchesTheFIPSVectors() {
    #expect(SHA256.hex(Data()) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    #expect(SHA256.hex(Data("abc".utf8)) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    #expect(
        SHA256.hex(Data("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".utf8))
            == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    )
    #expect(
        SHA256.hex(Data(repeating: 0x61, count: 1_000))
            == "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"
    )
}

@Test func theRecordingHeaderHoldsTheTimeZoneOfTheIdentity() throws {
    let zoned = WatchRunIdentity(
        runId: "run-zone", preparedRunId: nil, family: nil, powerSource: .watch, device: "Apple Watch",
        startedAt: 1_797_408_000_000, timeZone: "Europe/Amsterdam"
    )
    var recorder = WatchRunRecorder(identity: zoned, steps: [])
    _ = feed(&recorder, seconds: 3)
    #expect(try RecordingCodec.decode(recorder.finish().data).header.timeZone == "Europe/Amsterdam")
}

/// The runner presses Lap at the end of a rep, just after the rep ended by itself. The easy step must keep its time.
@Test func aPressJustAfterAnAutomaticEndDoesNotEndTheNextStep() throws {
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(runId: "r", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 1),
        steps: [
            PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 60), target: .none),
            PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: 120), target: .none),
            PreparedStep(name: "Cool-down", kind: .coolDown, end: .time(seconds: 60), target: .none),
        ]
    )
    for second in 0...240 {
        recorder.record(WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 4, buttonPressed: second == 61))
    }
    #expect(recorder.completedSteps.map(\.endedAtSec) == [60, 180, 240])
}

@Test func manualLapsStopAtTheSharedStepEventLimit() throws {
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(runId: "r-laps", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 1),
        steps: []
    )
    let totalSeconds = RecordingCodec.maxStepEvents + 10
    for second in 0..<totalSeconds {
        recorder.record(WatchRunSample(
            elapsedSec: Double(second),
            distanceM: Double(second) * 3,
            buttonPressed: second > 0
        ))
    }
    let finished = try recorder.finish()
    #expect(finished.recording.header.stepEvents.count == RecordingCodec.maxStepEvents)
    #expect(finished.steps.count == RecordingCodec.maxStepEvents)
    #expect(finished.recording.header.stepEvents.last?.stepIndex == RecordingCodec.maxStepEvents - 1)
    #expect(finished.recording.header.stepEvents.last?.endedAtSec == totalSeconds)
    #expect(try RecordingCodec.decode(finished.data).header.stepEvents.count == RecordingCodec.maxStepEvents)
}
