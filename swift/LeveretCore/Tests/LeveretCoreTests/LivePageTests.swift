import Foundation
@testable import LeveretCore
import Testing

private let band = PreparedStepTarget.power(minWatts: 285, maxWatts: 300)

private func step(_ kind: PreparedStepKind, _ end: PreparedStepEnd, _ target: PreparedStepTarget = .none) -> PreparedStep {
    PreparedStep(name: "\(kind)", kind: kind, end: end, target: target)
}

private let intervals = [
    step(.warmUp, .time(seconds: 600)), step(.work, .time(seconds: 240), band), step(.recovery, .time(seconds: 120)),
    step(.work, .time(seconds: 240), band), step(.coolDown, .time(seconds: 600)),
]

@Test func eachRunHasThePagesThatItCanFill() {
    #expect(LivePage.pages(isRace: true, steps: []) == [.live, .splits])
    #expect(LivePage.pages(isRace: false, steps: []) == [.live, .splits])
    #expect(LivePage.pages(isRace: false, steps: [step(.work, .time(seconds: 2400), band)]) == [.live, .splits])
    #expect(LivePage.pages(isRace: false, steps: intervals) == [.live, .upNext, .repLaps])
    let long = [step(.warmUp, .time(seconds: 600)), step(.work, .time(seconds: 3600), band)]
    #expect(LivePage.pages(isRace: false, steps: long) == [.live, .upNext, .splits])
    let longReps = [step(.work, .distance(meters: 8000), band), step(.work, .distance(meters: 8000), band)]
    #expect(LivePage.pages(isRace: false, steps: longReps) == [.live, .upNext, .repLaps, .splits])
}

@Test func theWorkoutLeftIsATotalOnlyWhenEachStepCountsTheSame() {
    func left(_ steps: [PreparedStep], active index: Int, _ remaining: StepRemaining) -> WorkoutLeft? {
        WorkoutLeft(steps: steps, activeIndex: index, remaining: remaining)
    }
    #expect(left(intervals, active: 2, .seconds(102)) == .seconds(102 + 240 + 600))
    #expect(left(intervals, active: 4, .seconds(30)) == .seconds(30))
    let track = [step(.work, .distance(meters: 400)), step(.recovery, .distance(meters: 200)), step(.work, .distance(meters: 400))]
    #expect(left(track, active: 0, .meters(150)) == .meters(750))
    let mixed = [step(.work, .time(seconds: 60)), step(.recovery, .distance(meters: 200)), step(.work, .time(seconds: 60))]
    #expect(left(mixed, active: 0, .seconds(30)) == .steps(3))
    #expect(left(mixed, active: 2, .seconds(30)) == .seconds(30))
    let button = [step(.work, .time(seconds: 60)), step(.coolDown, .button)]
    #expect(left(button, active: 0, .seconds(30)) == .steps(2))
    #expect(left(button, active: 1, .open) == .steps(1))
    #expect(left(button, active: 5, .open) == nil)
}

private func recorder(_ steps: [PreparedStep], seconds: Int, power: (Int) -> Double) -> WatchRunRecorder {
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(runId: "r", preparedRunId: nil, family: nil, powerSource: .pod, device: "Watch", startedAt: 0), steps: steps
    )
    for second in 0...seconds {
        recorder.record(WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 4, powerW: power(second), heartRateBpm: 160))
    }
    return recorder
}

@Test func theOpenStepGivesTheSameNumbersAsTheClosedStep() throws {
    var open = recorder(intervals, seconds: 839) { Double($0 % 10) + 290 }
    let live = try #require(open.openStepSummary)
    #expect(live.stepIndex == 1)
    #expect(live.startedAtSec == 600)
    let closed = try #require(open.finish().steps.last)
    #expect(live.actualAvgPowerW == closed.actualAvgPowerW)
    #expect(live.actualAvgHrBpm == closed.actualAvgHrBpm)
    #expect(live.actualDistanceM == closed.actualDistanceM)
    #expect(recorder([], seconds: 20) { _ in 200 }.openStepSummary == nil)
}

@Test func theRepsAreTheWorkStepsWithTheirPlaceInTheWorkout() throws {
    let done = recorder(intervals, seconds: 960) { $0 < 840 ? 292 : 280 }
    let reps = RepTable(steps: intervals, completed: done.completedSteps)
    #expect(reps.rows.map(\.number) == [1])
    #expect(reps.measures == [.power, .pace])
    #expect(reps.sharedTarget == band)
    #expect(reps.number(ofStep: 3) == 2)
    #expect(reps.number(ofStep: 2) == nil)
}

@Test func theTargetSetsTheFirstColumnOfTheReps() {
    let pace = step(.work, .time(seconds: 60), .pace(minSecondsPerKilometer: 230, maxSecondsPerKilometer: 240))
    let heartRate = step(.work, .time(seconds: 60), .heartRate(minBeatsPerMinute: 150, maxBeatsPerMinute: 160))
    #expect(RepTable(steps: [pace, pace], completed: []).measures == [.pace, .power])
    #expect(RepTable(steps: [heartRate, heartRate], completed: []).measures == [.heartRate, .pace])
    let mixed = RepTable(steps: [pace, heartRate], completed: [])
    #expect(mixed.measures == [.power, .pace])
    #expect(mixed.sharedTarget == nil)
}

@Test func theSpreadIsTheDifferenceOfTheShownNumbers() {
    let display = WatchDisplay.standard
    #expect(display.spread(of: [291.6, 290.4, 293.4], measure: .power) == 3)
    #expect(display.spread(of: [229.6, 231.4], measure: .pace) == 1)
    #expect(display.spread(of: [160, nil, 164], measure: .heartRate) == 4)
    #expect(display.spread(of: [291], measure: .power) == nil)
    #expect(WatchDisplay(unit: .mi, cpWatts: 300).spread(of: [291, 300], measure: .power) == 3)
}

@Test func aRaceSplitComparesTheShownSecondsWithTheGoalPace() {
    // 1:25:00 over the half marathon is 241.7 s per kilometer, so the watch shows 4:02.
    let race = RaceGoal.halfMarathon(goalSec: 5100, powerCapW: nil)
    #expect(race.splitGap(DistanceSplit(number: 1, durationSec: 238.6, averagePowerW: nil), unit: .km) == -3)
    #expect(race.splitGap(DistanceSplit(number: 1, durationSec: 242.4, averagePowerW: nil), unit: .km) == 0)
    #expect(race.splitGap(DistanceSplit(number: 1, durationSec: 400, averagePowerW: nil), unit: .mi) == 11)
    #expect(RaceGoal.halfMarathon(goalSec: nil, powerCapW: nil).splitGap(DistanceSplit(number: 1, durationSec: 238, averagePowerW: nil), unit: .km) == nil)
}

@Test func onlyACheckpointAheadIsAnEstimate() {
    let passed = RaceCheckpoint.all(passed: [5000: 1208, 10_000: 2412], elapsedSec: 3480, distanceM: 14_500)
    #expect(passed.map(\.sec) == [1208, 2412, 3600])
    #expect(passed.map(\.isEstimate) == [false, false, true])
    #expect(passed.map(\.name) == ["5K", "10K", "15K"])
    // The pace of the first meters is no estimate.
    #expect(RaceCheckpoint.all(passed: [:], elapsedSec: 60, distanceM: 200).map(\.sec) == [nil, nil, nil])
}
