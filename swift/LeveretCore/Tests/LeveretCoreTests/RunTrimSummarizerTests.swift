import LeveretCore
import Testing

// The expected values are the output of `computeStepResults` in `packages/ingest/src/RecordingCodec.ts` for the same
// samples, after `sliceSampleColumns` cut them to the same range.

private let seconds = Array(0..<40)

/// 40 seconds with missing samples, without the seconds outside `trim`, on the timeline of the trimmed run.
private func varied(_ trim: RunTrimRange) -> RunSampleSet {
    let kept = Array(trim.startSec...trim.endSec)
    func metres(_ second: Int) -> Double { (Double(second) * 3.93 * 10).rounded() / 10 }
    return RunSampleSet(
        elapsedSec: kept.map { $0 - trim.startSec },
        powerW: kept.map { $0 % 7 == 0 ? nil : 240 + Double($0 * 13 % 50) },
        heartRateBpm: kept.map { $0 % 9 == 0 ? nil : 140 + Double($0 * 5 % 21) },
        speedMps: kept.map { $0 % 11 == 0 ? 0 : 3.5 + Double($0 % 6) * 0.2 },
        distanceM: kept.map { ((metres($0) - metres(trim.startSec)) * 10).rounded() / 10 }
    )
}

private func step(_ index: Int, _ from: Int, _ to: Int, pct: Double? = 50, power: ClosedRange<Double>? = nil) -> RunStepResult {
    RunStepResult(
        stepIndex: index, name: "Step", kind: .work, startedAtSec: from, endedAtSec: to, actualDurationSec: to - from,
        actualDistanceM: 0, plannedMinPowerW: power?.lowerBound, plannedMaxPowerW: power?.upperBound, inTargetPct: pct
    )
}

private struct Summary: Equatable {
    var from, to, duration: Int
    var distance: Double
    var power, heart, speed, pct: Double?

    init(_ from: Int, _ to: Int, _ duration: Int, _ distance: Double, _ power: Double?, _ heart: Double?, _ speed: Double?, _ pct: Double?) {
        (self.from, self.to, self.duration, self.distance) = (from, to, duration, distance)
        (self.power, self.heart, self.speed, self.pct) = (power, heart, speed, pct)
    }

    init(_ step: RunStepResult) {
        self.init(
            step.startedAtSec, step.endedAtSec, step.actualDurationSec, step.actualDistanceM, step.averagePowerW,
            step.averageHeartRateBpm, step.averageSpeedMps, step.inTargetPct
        )
    }
}

private let trim = RunTrimRange(startSec: 5, endSec: 31)

private func summaries(power: ClosedRange<Double>? = nil, target: PreparedStepTarget? = nil) -> [Summary] {
    let steps = [step(0, 0, 18, power: power), step(1, 18, 40, power: power)]
    let targets = target.map { [0: $0, 1: $0] } ?? [:]
    return RunStepResult.trimmed(steps, to: trim, samples: varied(trim), targets: targets).map(Summary.init)
}

private func expected(_ first: Double?, _ second: Double?) -> [Summary] {
    [Summary(0, 13, 13, 51, 261.5, 150, 3.692, first), Summary(13, 26, 13, 51.1, 269, 151, 3.631, second)]
}

@Test func aCutStepHasTheValuesOfTheSummarizerForEachTarget() {
    #expect(summaries(power: 250...275) == expected(54.5, 45.5))
    #expect(summaries(target: .heartRate(minBeatsPerMinute: 145, maxBeatsPerMinute: 155)) == expected(50, 45.5))
    #expect(summaries(target: .pace(minSecondsPerKilometer: 230, maxSecondsPerKilometer: 265)) == expected(50, 41.7))
    #expect(summaries(target: PreparedStepTarget.none) == expected(nil, nil))
}

@Test func aCutStepUsesTheHeartRateOrPaceTargetOfTheAnswer() {
    func shares(_ body: (inout RunStepResult) -> Void) -> [Double?] {
        var steps = [step(0, 0, 18), step(1, 18, 40)]
        for index in steps.indices { body(&steps[index]) }
        return RunStepResult.trimmed(steps, to: trim, samples: varied(trim)).map(\.inTargetPct)
    }
    #expect(shares { ($0.plannedMinHeartRateBpm, $0.plannedMaxHeartRateBpm) = (145, 155) } == [50, 45.5])
    #expect(shares { ($0.plannedMinPaceSecPerKm, $0.plannedMaxPaceSecPerKm) = (230, 265) } == [50, 41.7])
}

@Test func aCutOf10SecondsRunsToTheSampleAtItsEnd() {
    let samples = RunSampleSet(
        elapsedSec: Array(0...10), powerW: Array(repeating: 258, count: 11), heartRateBpm: Array(repeating: 150, count: 11),
        speedMps: Array(repeating: 4, count: 11), distanceM: (0...10).map { Double($0 * 4) }
    )
    // The response has no heart rate target, and every sample of the whole step was in it.
    let cut = RunStepResult.trimmed([step(0, 0, 40, pct: 100)], to: RunTrimRange(startSec: 0, endSec: 10), samples: samples)
    #expect(cut.map(Summary.init) == [Summary(0, 10, 10, 40, 258, 150, 4, 100)])
}

@Test func anUnknownTargetGivesAShareOnlyWhenItHoldsForEachPart() {
    func share(_ pct: Double?) -> Double? {
        RunStepResult.trimmed([step(0, 0, 40, pct: pct)], to: trim, samples: varied(trim)).first?.inTargetPct
    }
    #expect(share(100) == 100 && share(0) == 0)
    #expect(share(62.5) == nil && share(nil) == nil)
}
