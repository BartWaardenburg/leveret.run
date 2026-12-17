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
    #expect(abs(share - 2.0 / 3.0) < 1e-12)

    let rep = try #require(finished.steps.first { $0.kind == .work })
    #expect(rep.powerZone == .inTarget)
    let repPace = try #require(rep.averagePaceSecPerKm)
    #expect(abs(repPace - 200) < 1e-9)
}

@Test func aRunWithoutAPowerTargetHasNoInTargetShare() throws {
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
    (Double?.none, TargetZoneStatus.none),
    (Double?.some(.nan), TargetZoneStatus.none),
])
func theLivePowerZoneUsesTheBoundsOfThePowerTarget(power: Double?, expected: TargetZoneStatus) {
    #expect(PreparedStepTarget.power(minWatts: 280, maxWatts: 300).powerZone(power) == expected)
    #expect(PreparedStepTarget.heartRate(minBeatsPerMinute: 140, maxBeatsPerMinute: 150).powerZone(power) == .none)
}
