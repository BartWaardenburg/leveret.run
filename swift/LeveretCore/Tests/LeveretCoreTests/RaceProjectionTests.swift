import Foundation
import LeveretCore
import Testing

private let goal = RaceGoal.halfMarathon(goalSec: 5100, powerCapW: 295)

@Test func aRunnerAheadOfTheGoalScheduleHasANegativeDelta() {
    // 10 km in 2400 s against a goal of 5100 s for 21.0975 km.
    let projection = RaceProjection.project(goal: goal, elapsedSec: 2400, distanceM: 10_000)
    #expect(projection.etaSec == 5063)
    #expect(projection.deltaSec == -37)
    #expect(projection.standing == .ahead)
    #expect(abs(projection.remainingM - 11_097.5) < 1e-9)
    #expect(abs(projection.progress - 10_000 / RaceGoal.halfMarathonMeters) < 1e-12)
}

@Test func theGapIsTheFinishTimeMinusTheGoal() {
    // A finish of 1:24:42 against a goal of 1:25:00 is 18 seconds ahead, also halfway.
    let projection = RaceProjection.project(goal: goal, elapsedSec: 2541, distanceM: RaceGoal.halfMarathonMeters / 2)
    #expect(projection.etaSec == 5082)
    #expect(projection.deltaSec == -18)
    #expect(projection.standing == .ahead)
}

@Test(arguments: [0.0, 120, 499])
func thereIsNoProjectionAndNoStandingBeforeFiveHundredMeters(distance: Double) {
    let projection = RaceProjection.project(goal: goal, elapsedSec: 30 + distance, distanceM: distance)
    #expect(projection.etaSec == nil && projection.deltaSec == nil && projection.standing == nil)
    #expect(projection.distanceM == distance)
}

@Test func aFinishTimeEqualToTheGoalIsNeverBehind() {
    for tenth in 5...210 {
        let distance = Double(tenth) * 100
        let schedule = 5100 * distance / RaceGoal.halfMarathonMeters
        for offset in stride(from: -3.0, through: 3, by: 0.1) {
            let projection = RaceProjection.project(goal: goal, elapsedSec: schedule + offset, distanceM: distance)
            let gap = (projection.etaSec ?? 0) - 5100
            #expect(projection.deltaSec == gap)
            #expect(projection.standing == (gap == 0 ? .onGoal : gap < 0 ? .ahead : .behind))
        }
    }
}

@Test func aRaceWithoutAGoalHasAFinishTimeAndNoStanding() {
    let race = RaceGoal.halfMarathon(goalSec: nil, powerCapW: nil)
    let projection = RaceProjection.project(goal: race, elapsedSec: 2400, distanceM: 10_000)
    #expect(projection.etaSec == 5063)
    #expect(projection.deltaSec == nil && projection.standing == nil)
    #expect(race.goalPaceSecPerKm == nil)
}

@Test func theProjectionStopsAtTheFinish() {
    let projection = RaceProjection.project(goal: goal, elapsedSec: 5050, distanceM: 21_300)
    #expect(projection.distanceM == RaceGoal.halfMarathonMeters)
    #expect(projection.remainingM == 0)
    #expect(projection.etaSec == 5050)
    #expect(projection.deltaSec == -50)
    #expect(projection.progress == 1)
}

@Test func aHalfMarathonHasFuelAtSevenAndFourteenKilometersAndFiveSegments() throws {
    #expect(goal.fuelMarksM == [7000, 14_000])
    let ends = goal.segmentEnds(count: 5)
    #expect(ends.count == 5)
    #expect(abs(ends[0] - 4219.5) < 1e-9)
    #expect(ends.last == RaceGoal.halfMarathonMeters)
    let goalPace = try #require(goal.goalPaceSecPerKm)
    #expect(abs(goalPace - 5100 / 21.0975) < 1e-9)
}

@Test func aFuelMarkOutsideTheCourseIsDropped() {
    let race = RaceGoal(distanceM: 10_000, goalSec: 2400, powerCapW: nil, fuelMarksM: [12_000, 5000, 0])
    #expect(race.fuelMarksM == [5000])
}

@Test func aPressNearAMarkerSnapsTheCourseDistanceToTheMarker() throws {
    // The watch measured 7.09 km at the 7 km marker.
    let offset = try #require(CourseMarkerSnap.snap(measuredM: 7090, offsetM: 0))
    #expect(offset == -90)
    // The offset stays, so the next marker uses the corrected distance.
    let next = try #require(CourseMarkerSnap.snap(measuredM: 8140, offsetM: offset))
    #expect(next == -140)
}

@Test func aPressFarFromAMarkerDoesNotSnap() {
    #expect(CourseMarkerSnap.snap(measuredM: 7400, offsetM: 0) == nil)
    #expect(CourseMarkerSnap.snap(measuredM: 7151, offsetM: 0) == nil)
    #expect(CourseMarkerSnap.snap(measuredM: 7150, offsetM: 0) == -150)
}

@Test func aPressNearTheStartDoesNotSnap() {
    #expect(CourseMarkerSnap.snap(measuredM: 80, offsetM: 0) == nil)
}
