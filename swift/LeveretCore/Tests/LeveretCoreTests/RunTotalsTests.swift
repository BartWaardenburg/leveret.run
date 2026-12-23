import Foundation
import LeveretCore
import Testing

private let identity = WatchRunIdentity(
    runId: "run-totals",
    preparedRunId: "prepared-1",
    family: .reps,
    powerSource: .pod,
    device: "Apple Watch",
    startedAt: 1_797_408_000_000
)

private let steps = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 4), target: .none),
    PreparedStep(name: "Rep 1", kind: .work, end: .time(seconds: 4), target: .power(minWatts: 280, maxWatts: 300)),
    PreparedStep(name: "Cool-down", kind: .coolDown, end: .time(seconds: 2), target: .none),
]

@Test func theTotalsCountThePowerReadingsInsideTheTargetSteps() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: steps)
    let repPower: [Double?] = [290, 310, nil, 285]
    for second in 0..<10 {
        let power: Double? = (4..<8).contains(second) ? repPower[second - 4] : 200
        recorder.record(WatchRunSample(
            elapsedSec: Double(second),
            distanceM: Double(second) * 5,
            powerW: power,
            heartRateBpm: 150,
            cadenceSpm: second.isMultiple(of: 2) ? 180 : nil
        ))
    }
    let finished = try recorder.finish()
    let totals = RunTotals.of(finished.recording)

    #expect(totals.distanceM == 45)
    #expect(totals.movingSec == 10)
    let pace = try #require(totals.averagePaceSecPerKm)
    #expect(abs(pace - 10 / 45 * 1000) < 1e-9)
    #expect(totals.averageHeartRateBpm == 150)
    #expect(totals.averageCadenceSpm == 180)
    let share = try #require(totals.inTargetShare)
    // The step has 66.7%, and the share of the run is in whole percents.
    #expect(abs(share - 0.67) < 1e-12)

    let rep = try #require(finished.steps.first { $0.kind == .work })
    #expect(rep.zone == .inTarget)
    let repPace = try #require(rep.averagePaceSecPerKm)
    #expect(abs(repPace - 200) < 1e-9)
}

/// 23 of 40 readings are 57.5%. The web shows 58%, so the watch and the phone must show it too.
@Test func aHalfPercentInTargetRoundsUpAsOnTheWeb() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: [
        PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 40), target: .power(minWatts: 280, maxWatts: 300)),
    ])
    for second in 0..<40 {
        recorder.record(WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 4, powerW: second < 23 ? 290 : 320))
    }
    let watch = try #require(RunTotals.of(try recorder.finish().recording).inTargetShare)
    #expect((watch * 100).rounded() == 58)
    let step = RunStepResult(
        stepIndex: 0, name: "Rep", kind: .work, startedAtSec: 0, endedAtSec: 40, actualDurationSec: 40, actualDistanceM: 160, inTargetPct: 57.5
    )
    let phone = try #require(RunStepResult.inTargetShare([step]))
    #expect((phone * 100).rounded() == 58)
}

@Test func theTotalsCountEachTargetInItsOwnMeasure() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: [
        PreparedStep(name: "HR", kind: .work, end: .time(seconds: 4), target: .heartRate(minBeatsPerMinute: 140, maxBeatsPerMinute: 150)),
        PreparedStep(name: "Pace", kind: .work, end: .time(seconds: 4), target: .pace(minSecondsPerKilometer: 240, maxSecondsPerKilometer: 260)),
        PreparedStep(name: "Out", kind: .coolDown, end: .button, target: .none),
    ])
    let heartRates: [Double?] = [139, 145, nil, 150]
    let speeds: [Double?] = [4, 5, 0, 4]
    for second in 0..<9 {
        recorder.record(WatchRunSample(
            elapsedSec: Double(second), distanceM: Double(second) * 4, powerW: 400,
            heartRateBpm: second < 4 ? heartRates[second] : 145, speedMps: (4..<8).contains(second) ? speeds[second - 4] : 4
        ))
    }
    let finished = try recorder.finish()
    // Heart rate: 2 of 3 readings in the target. Pace: 2 of 3, because a speed of zero has no pace.
    let share = try #require(RunTotals.of(finished.recording).inTargetShare)
    #expect(abs(share - 0.67) < 1e-12)
    #expect(finished.steps.map(\.zone) == [.inTarget, .inTarget, .none])
    #expect(finished.steps[0].measuredAverage == finished.steps[0].actualAvgHrBpm)
}

@Test func thePaceOfAStepIsItsDistanceOverItsTime() {
    let step = { (meters: Double, seconds: Int) in
        RunStepResult(
            stepIndex: 0, name: "Rep", kind: .work, startedAtSec: 0, endedAtSec: seconds, actualDurationSec: seconds,
            actualDistanceM: meters, averageSpeedMps: 4
        ).averagePaceSecPerKm
    }
    // 2.5 km in 12:30 is 5:00 per kilometer. The speed samples say 4 m/s, which is 4:10.
    #expect(step(2500, 750) == 300)
    #expect(step(0, 750) == 250)
    #expect(step(2500, 0) == 250)
    #expect(step(20, 600) == nil)
}

@Test func aRunWithoutATargetHasNoInTargetShare() throws {
    var recorder = WatchRunRecorder(identity: identity, steps: [])
    recorder.record(WatchRunSample(elapsedSec: 0, distanceM: 0, powerW: 250))
    recorder.record(WatchRunSample(elapsedSec: 1, distanceM: 3, powerW: 260))
    let totals = RunTotals.of(try recorder.finish().recording)
    #expect(totals.inTargetShare == nil)
    #expect(totals.averagePaceSecPerKm == nil)
    #expect(totals.averagePowerW == 255)
}

@Test(arguments: [
    (Double?.some(279), TargetZoneStatus.under),
    (Double?.some(280), TargetZoneStatus.inTarget),
    (Double?.some(300), TargetZoneStatus.inTarget),
    (Double?.some(301), TargetZoneStatus.over),
    (Double?.some(279.6), TargetZoneStatus.inTarget),
    (Double?.some(300.4), TargetZoneStatus.inTarget),
    (Double?.some(300.6), TargetZoneStatus.over),
    (Double?.none, TargetZoneStatus.none),
    (Double?.some(.nan), TargetZoneStatus.none),
])
func theLivePowerZoneUsesTheBoundsOfThePowerTarget(power: Double?, expected: TargetZoneStatus) {
    #expect(PreparedStepTarget.power(minWatts: 280, maxWatts: 300).zone(of: power) == expected)
    #expect(PreparedStepTarget.none.zone(of: power) == .none)
}
