import Foundation
import LeveretCore
import Testing

private let tenK = [
    EffortRecord(distanceM: 10000, elapsedSeconds: 2520, date: "2026-03-08", runId: "a"),
    EffortRecord(distanceM: 10000, elapsedSeconds: 2460, date: "2026-05-17", runId: "b"),
    EffortRecord(distanceM: 10000, elapsedSeconds: 2490, date: "2026-07-02", runId: "c"),
    EffortRecord(distanceM: 10000, elapsedSeconds: 2398, date: "2026-09-20", runId: "d"),
    EffortRecord(distanceM: 10000, elapsedSeconds: 2410, date: "2026-11-01", runId: "e"),
    EffortRecord(distanceM: 10000, elapsedSeconds: 2385, date: "2026-12-06", runId: "f"),
    EffortRecord(distanceM: 10000, elapsedSeconds: 2700, date: "2026-01-04", runId: "g"),
]

@Test func theGapMatchesTheShownTimes() {
    let efforts = [
        EffortRecord(distanceM: 5000, elapsedSeconds: 1200.4, date: "2026-12-01", runId: "a"),
        EffortRecord(distanceM: 5000, elapsedSeconds: 1200.6, date: "2026-12-08", runId: "b"),
    ]
    #expect(BestEfforts.ranked(efforts).map(\.gapSeconds) == [0, 1])
}

@Test func theScreenTextHasATrueMinusSignAndDataKeepsTheAsciiSign() {
    #expect(RunFormat.shown(-2.84, digits: 1) == "\u{2212}2.8")
    #expect(RunFormat.shown(2.84, digits: 1) == "2.8")
    #expect(RunFormat.fixed(-2.84, digits: 1) == "-2.8")
}

@Test func theRankedListHoldsTheFiveFastestWithGapsAndBars() {
    let ranked = BestEfforts.ranked(tenK)
    #expect(ranked.map(\.record.runId) == ["f", "d", "e", "b", "c"])
    #expect(ranked.map(\.rank) == [1, 2, 3, 4, 5])
    #expect(ranked[0].gapSeconds == 0)
    #expect(ranked[0].barFraction == 1)
    #expect(ranked[1].gapSeconds == 13)
    #expect(abs(ranked[4].barFraction - 2385.0 / 2490) < 1e-12)
    #expect(BestEfforts.ranked([]).isEmpty)
    #expect(BestEfforts.ranked(tenK, limit: 2).count == 2)
}

@Test func equalTimesRankTheEarlierDateFirst() {
    let ranked = BestEfforts.ranked([
        EffortRecord(distanceM: 5000, elapsedSeconds: 1100, date: "2026-06-01", runId: "late"),
        EffortRecord(distanceM: 5000, elapsedSeconds: 1100, date: "2026-02-01", runId: "early"),
    ])
    #expect(ranked.map(\.record.runId) == ["early", "late"])
}

@Test func theProgressionMarksEachNewRecord() {
    let points = BestEfforts.progression(tenK)
    #expect(points.map(\.record.runId) == ["g", "a", "b", "c", "d", "e", "f"])
    #expect(points.map(\.isRecord) == [true, true, true, false, true, false, true])
    #expect(points.map(\.bestSoFar) == [2700, 2520, 2460, 2460, 2398, 2398, 2385])
    #expect(BestEfforts.recordSteps(tenK).map(\.record.runId) == ["g", "a", "b", "d", "f"])
}

@Test func invalidTimesStayOutOfTheRanksAndTheProgression() {
    let records = [
        EffortRecord(distanceM: 1000, elapsedSeconds: 0, date: "2026-01-01", runId: "zero"),
        EffortRecord(distanceM: 1000, elapsedSeconds: .nan, date: "2026-01-02", runId: "nan"),
        EffortRecord(distanceM: 1000, elapsedSeconds: 210, date: "2026-01-03", runId: "ok"),
    ]
    #expect(BestEfforts.ranked(records).map(\.record.runId) == ["ok"])
    #expect(BestEfforts.progression(records).map(\.record.runId) == ["ok"])
}

@Test func distanceLabelsAreShortNames() {
    #expect(BestEfforts.standardDistances.map { BestEfforts.label(distanceM: $0) } == ["1K", "5K", "10K", "15K", "Half"])
    #expect(BestEfforts.label(distanceM: 42195) == "Marathon")
    #expect(BestEfforts.label(distanceM: 1609) == "1609 m")
}

@Test func runFormatGivesTabularTimesPacesAndDistances() {
    #expect(RunFormat.duration(seconds: 2385) == "39:45")
    #expect(RunFormat.duration(seconds: 5045) == "1:24:05")
    #expect(RunFormat.duration(seconds: 59.6) == "1:00")
    #expect(RunFormat.duration(seconds: -1) == "-")
    #expect(RunFormat.pace(secondsPerKm: 245) == "4:05")
    #expect(RunFormat.pace(secondsPerKm: 245, unit: .mi) == "6:34")
    #expect(RunFormat.pace(secondsPerKm: 0) == "-")
    #expect(RunFormat.distance(meters: 12_437) == "12.4")
    #expect(RunFormat.distance(meters: 16_093.44, unit: .mi) == "10.0")
    #expect(RunFormat.signedDuration(seconds: 42) == "+0:42")
    #expect(RunFormat.signedDuration(seconds: -65) == "\u{2212}1:05")
    #expect(RunFormat.fixed(-0.04, digits: 1) == "0.0")
    #expect(RunFormat.fixed(3.14159, digits: 3) == "3.142")
    #expect(RunFormat.fixed(7.6, digits: 0) == "8")
    #expect(tenK[5].secondsPerKm == 238.5)
}

@Test func theHalfMarathonRangeSpansTheRiegelPredictions() throws {
    let efforts = [
        EffortRecord(distanceM: 1000, elapsedSeconds: 200, date: "2026-12-01", runId: "short"),
        EffortRecord(distanceM: 5000, elapsedSeconds: 1140, date: "2026-12-01", runId: "five"),
        EffortRecord(distanceM: 10000, elapsedSeconds: 2385, date: "2026-12-06", runId: "ten"),
        EffortRecord(distanceM: 15000, elapsedSeconds: 3660, date: "2026-11-15", runId: "fifteen"),
    ]
    let range = try #require(RaceTimeRange.predict(from: efforts))
    let predict = { (seconds: Double, meters: Double) in seconds * pow(RaceGoal.halfMarathonMeters / meters, 1.06) }
    let expected = [predict(1140, 5000), predict(2385, 10000), predict(3660, 15000)].sorted()
    #expect(abs(range.fastestSec - expected[0]) < 1e-9)
    #expect(abs(range.likelySec - expected[1]) < 1e-9)
    #expect(abs(range.slowestSec - expected[2]) < 1e-9)
    #expect(RaceTimeRange.predict(from: [efforts[0]]) == nil)
}
