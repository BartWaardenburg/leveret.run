import Foundation
import LeveretCore
import Testing

private let goal = RaceGoal.halfMarathon(goalSec: 5100, powerCapW: 295)

@Test func aRunnerAheadOfTheGoalScheduleHasANegativeDelta() {
    // 10 km in 2400 s against a goal of 5100 s for 21.0975 km.
    let projection = RaceProjection.project(goal: goal, elapsedSec: 2400, distanceM: 10_000)
    let schedule = 5100 * 10_000 / RaceGoal.halfMarathonMeters
    #expect(abs(projection.deltaSec - (2400 - schedule)) < 1e-9)
    #expect(projection.deltaSec < 0)
    #expect(abs(projection.etaSec - 2400 * RaceGoal.halfMarathonMeters / 10_000) < 1e-9)
    #expect(abs(projection.remainingM - 11_097.5) < 1e-9)
    #expect(abs(projection.progress - 10_000 / RaceGoal.halfMarathonMeters) < 1e-12)
}

@Test func theProjectionUsesTheGoalTimeBeforeTwoHundredMeters() {
    let projection = RaceProjection.project(goal: goal, elapsedSec: 30, distanceM: 120)
    #expect(projection.etaSec == 5100)
}

@Test func theProjectionStopsAtTheFinish() {
    let projection = RaceProjection.project(goal: goal, elapsedSec: 5050, distanceM: 21_300)
    #expect(projection.distanceM == RaceGoal.halfMarathonMeters)
    #expect(projection.remainingM == 0)
    #expect(projection.etaSec == 5050)
    #expect(projection.deltaSec == -50)
    #expect(projection.progress == 1)
}

@Test func aHalfMarathonHasFuelAtSevenAndFourteenKilometersAndFiveSegments() {
    #expect(goal.fuelMarksM == [7000, 14_000])
    let ends = goal.segmentEnds(count: 5)
    #expect(ends.count == 5)
    #expect(abs(ends[0] - 4219.5) < 1e-9)
    #expect(ends.last == RaceGoal.halfMarathonMeters)
    #expect(abs(goal.goalPaceSecPerKm - 5100 / 21.0975) < 1e-9)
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
