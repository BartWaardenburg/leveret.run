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
    #expect(RunStepResult.sharedWorkTarget(steps) == 300...325)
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
