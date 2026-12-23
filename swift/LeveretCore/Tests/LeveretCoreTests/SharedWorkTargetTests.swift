import Foundation
import LeveretCore
import Testing

private func step(_ index: Int, _ kind: PreparedStepKind, low: Double? = nil, high: Double? = nil) -> RunStepResult {
    RunStepResult(
        stepIndex: index, name: "Step \(index)", kind: kind, startedAtSec: index * 300, endedAtSec: index * 300 + 300,
        actualDurationSec: 300, actualDistanceM: 1000, plannedMinPowerW: low, plannedMaxPowerW: high
    )
}

@Test func workStepsWithOneTargetShareIt() {
    let steps = [step(0, .warmUp), step(1, .work, low: 300, high: 325), step(2, .recovery), step(3, .work, low: 300, high: 325)]
    #expect(RunStepResult.sharedWorkTarget(steps) == .power(minWatts: 300, maxWatts: 325))
}

@Test func aWorkStepWithoutATargetRemovesTheSharedTarget() {
    let steps = [step(0, .work, low: 300, high: 325), step(1, .recovery), step(2, .work)]
    #expect(RunStepResult.sharedWorkTarget(steps) == nil)
}

@Test func workStepsWithDifferentTargetsShareNoTarget() {
    let steps = [step(0, .work, low: 300, high: 325), step(1, .work, low: 310, high: 325)]
    #expect(RunStepResult.sharedWorkTarget(steps) == nil)
}

@Test func aRunWithoutWorkStepsHasNoSharedTarget() {
    #expect(RunStepResult.sharedWorkTarget([step(0, .warmUp, low: 200, high: 220)]) == nil)
    #expect(RunStepResult.sharedWorkTarget([]) == nil)
}

@Test func aHeartRateAndAPaceTargetAreSharedToo() {
    var (heart, pace) = (step(0, .work), step(0, .work))
    (heart.plannedMinHeartRateBpm, heart.plannedMaxHeartRateBpm) = (150, 160)
    (pace.plannedMinPaceSecPerKm, pace.plannedMaxPaceSecPerKm) = (240, 250)
    #expect(RunStepResult.sharedWorkTarget([heart, heart]) == .heartRate(minBeatsPerMinute: 150, maxBeatsPerMinute: 160))
    #expect(RunStepResult.sharedWorkTarget([pace, pace]) == .pace(minSecondsPerKilometer: 240, maxSecondsPerKilometer: 250))
    #expect(RunStepResult.sharedWorkTarget([heart, pace]) == nil)
    // Limits in the wrong order are no target.
    (heart.plannedMinHeartRateBpm, heart.plannedMaxHeartRateBpm) = (160, 150)
    #expect(heart.target == nil)
}

/// A lap of a run without a plan is no rep, so a review keeps it out of the rep numbers.
@Test func aLapIsNoRep() throws {
    let json = """
    [{"stepIndex":0,"name":"Lap 1","kind":"work","isLap":true,"startedAtSec":0,"endedAtSec":60,"actualDurationSec":60,"actualDistanceM":200,"inTargetPct":50},
     {"stepIndex":1,"name":"Rep 1","kind":"work","startedAtSec":60,"endedAtSec":120,"actualDurationSec":60,"actualDistanceM":200,"inTargetPct":100},
     {"stepIndex":2,"name":"Easy","kind":"recovery","startedAtSec":120,"endedAtSec":180,"actualDurationSec":60,"actualDistanceM":100}]
    """
    let steps = try JSONDecoder().decode([RunStepResult].self, from: Data(json.utf8))
    #expect(steps.map(\.isRep) == [false, true, false])
    #expect(RunStepResult.inTargetShare(steps) == 1)
}
