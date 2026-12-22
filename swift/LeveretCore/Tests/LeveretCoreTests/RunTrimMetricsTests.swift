import Foundation
import LeveretCore
import Testing

private func samples(seconds: Int, power: (Int) -> Double, speed: Double = 4, heart: Double = 150) -> RunSampleSet {
    let all = Array(0..<seconds)
    return RunSampleSet(
        elapsedSec: all, powerW: all.map { power($0) }, heartRateBpm: all.map { _ in heart }, speedMps: all.map { _ in speed },
        altitudeM: all.map { Double($0 % 10) }, distanceM: all.map { Double($0) * speed }
    )
}

private let plan = [
    RunStepResult(stepIndex: 0, name: "Warm-up", kind: .warmUp, startedAtSec: 0, endedAtSec: 600, actualDurationSec: 600, actualDistanceM: 1800, averagePowerW: 200),
    RunStepResult(stepIndex: 1, name: "Rep 1", kind: .work, startedAtSec: 600, endedAtSec: 900, actualDurationSec: 300, actualDistanceM: 1200, averagePowerW: 301, plannedMinPowerW: 290, plannedMaxPowerW: 310, inTargetPct: 93),
    RunStepResult(stepIndex: 2, name: "Rep 2", kind: .work, startedAtSec: 900, endedAtSec: 1200, actualDurationSec: 300, actualDistanceM: 1200, averagePowerW: 303, plannedMinPowerW: 290, plannedMaxPowerW: 310, inTargetPct: 91),
]

@Test func theStepsOfATrimmedRunStandOnTheTimelineOfTheKeptSamples() {
    let trim = RunTrimRange(startSec: 300, endSec: 1050)
    // The kept samples start at zero: 300 s of warm-up, 300 s of rep 1, 150 s of rep 2.
    let kept = samples(seconds: 751, power: { $0 < 300 ? 200 : ($0 < 700 ? 300 : 320) })
    let steps = RunStepResult.trimmed(plan, to: trim, samples: kept)
    #expect(steps.map(\.startedAtSec) == [0, 300, 600])
    #expect(steps.map(\.endedAtSec) == [300, 600, 750])
    #expect(steps[0].actualDurationSec == 300)
    // The whole step keeps the values of the server.
    #expect(steps[1].averagePowerW == 301 && steps[1].inTargetPct == 93 && steps[1].actualDurationSec == 300)
    // The cut step: 100 s at 300 W and 50 s at 320 W, against a target of 290 to 310 W.
    #expect(steps[2].actualDurationSec == 150)
    #expect(abs((steps[2].averagePowerW ?? 0) - 306.667) < 0.01)
    #expect(abs((steps[2].inTargetPct ?? 0) - 66.667) < 0.01)
}

@Test func aStepOutsideTheTrimIsGone() {
    let steps = RunStepResult.trimmed(plan, to: RunTrimRange(startSec: 0, endSec: 900), samples: samples(seconds: 901, power: { _ in 300 }))
    #expect(steps.map(\.name) == ["Warm-up", "Rep 1"])
    #expect(steps == Array(plan.prefix(2)))
}

@Test func aFullRangeChangesNoStep() {
    #expect(RunStepResult.trimmed(plan, to: RunTrimRange(startSec: 0, endSec: 1200), samples: samples(seconds: 1201, power: { _ in 300 })) == plan)
}

@Test func oneHourAtCriticalPowerIsALoadOf100() {
    #expect(abs(RunTrimMetrics.load(samples(seconds: 3600, power: { _ in 280 }), cp: 280) - 100) < 0.001)
    #expect(abs(RunTrimMetrics.load(samples(seconds: 1800, power: { _ in 280 }), cp: 280) - 50) < 0.001)
    // The demo has a sample at each 5 seconds.
    let sparse = RunSampleSet(elapsedSec: Array(stride(from: 0, to: 3600, by: 5)), powerW: Array(repeating: 280, count: 720))
    #expect(abs(RunTrimMetrics.load(sparse, cp: 280) - 100) < 0.001)
    #expect(RunTrimMetrics.load(sparse, cp: 0) == 0)
}

@Test func theSignatureHoldsTheMeanOfEachPart() {
    let run = samples(seconds: 640, power: { _ in 250 }, speed: 4, heart: 141)
    let signature = RunTrimMetrics.signature(run)
    #expect(signature.paceSecPerKm.count == 64 && signature.heartRateBpm.count == 64)
    #expect(signature.paceSecPerKm.allSatisfy { $0 == 250 })
    #expect(signature.heartRateBpm.allSatisfy { $0 == 141 })
    #expect(RunTrimMetrics.signature(RunSampleSet(elapsedSec: [])).paceSecPerKm.allSatisfy { $0 == nil })
}

@Test func theBestPowerAndTheFastestDistanceStayInsideTheRun() throws {
    let run = samples(seconds: 600, power: { (200..<260).contains($0) ? 400 : 200 })
    #expect(RunTrimMetrics.bestPower(run, durationSec: 60) == 400)
    #expect(RunTrimMetrics.bestPower(run, durationSec: 120) == 300)
    #expect(RunTrimMetrics.bestPower(run, durationSec: 601) == nil)
    #expect(abs(try #require(RunTrimMetrics.fastestSeconds(run, meters: 1000)) - 250) < 0.001)
    #expect(RunTrimMetrics.fastestSeconds(run, meters: 5000) == nil)
}

@Test func theFastestDistanceFindsTheFastPart() throws {
    var distance = 0.0
    let distances = (0..<1000).map { second -> Double? in
        defer { distance += (400..<650).contains(second) ? 5 : 3 }
        return distance
    }
    let run = RunSampleSet(elapsedSec: Array(0..<1000), distanceM: distances)
    #expect(abs(try #require(RunTrimMetrics.fastestSeconds(run, meters: 1000)) - 200) < 0.001)
}

@Test func theClimbAndTheEfficiencyFollowTheSamples() throws {
    #expect(RunTrimMetrics.elevationGain(samples(seconds: 100, power: { _ in 1 })) == 90)
    #expect(RunTrimMetrics.steadyEfficiency(samples(seconds: 1199, power: { _ in 225 })) == nil)
    let drift = try #require(RunTrimMetrics.steadyEfficiency(samples(seconds: 1200, power: { $0 < 600 ? 300 : 270 })))
    #expect(abs(drift.wattsPerBpm - 1.9) < 0.0001)
    #expect(abs(drift.decouplingPct - 10) < 0.0001)
}

@Test func aChangedLoadGivesTheSeriesOfThatLoad() {
    let loads = [("2026-12-01", 80.0), ("2026-12-03", 60), ("2026-12-06", 120)]
    let base = FitnessModel.series(loads: loads, through: "2026-12-10")
    let expected = FitnessModel.series(loads: [loads[0], ("2026-12-03", 25), loads[2]], through: "2026-12-10")
    let adjusted = FitnessModel.adjusted(base, loadChanges: ["2026-12-03": -35])
    for (left, right) in zip(adjusted, expected) {
        #expect(left.date == right.date && abs(left.load - right.load) < 1e-9)
        #expect(abs(left.fitness - right.fitness) < 1e-9 && abs(left.fatigue - right.fatigue) < 1e-9 && abs(left.form - right.form) < 1e-9)
    }
    #expect(FitnessModel.adjusted(base, loadChanges: [:]) == base)
    // A load never goes below zero.
    #expect(FitnessModel.adjusted(base, loadChanges: ["2026-12-01": -500])[0].load == 0)
}
