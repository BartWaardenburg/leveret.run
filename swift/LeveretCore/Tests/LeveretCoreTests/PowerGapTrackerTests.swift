import LeveretCore
import Testing

@Test func readingsOneSecondApartGiveNoGap() {
    var tracker = PowerGapTracker()
    for second in 1...10 {
        #expect(tracker.record(at: Double(second)) == nil)
    }
    #expect(tracker.gaps.isEmpty)
    #expect(tracker.maximumGap == 1)
}

@Test func aGapOfExactlyTheLimitIsNotReported() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    #expect(tracker.record(at: 4) == nil)
    #expect(tracker.maximumGap == 3)
}

@Test func aGapLongerThanTheLimitIsReportedWithItsStart() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    tracker.record(at: 2)
    let gap = tracker.record(at: 7.5)
    #expect(gap == PowerGap(start: 2, length: 5.5))
    #expect(tracker.gaps == [PowerGap(start: 2, length: 5.5)])
    #expect(tracker.maximumGap == 5.5)
}

@Test func theFirstReadingClosesTheGapFromTheStart() {
    var tracker = PowerGapTracker(limit: 3)
    #expect(tracker.record(at: 4) == PowerGap(start: 0, length: 4))
}

@Test func anOpenGapRaisesTheMaximumBeforeItEnds() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    #expect(tracker.currentGap(at: 11) == 10)
    #expect(tracker.maximumGap == 10)
    #expect(tracker.gaps.isEmpty)
}

@Test func earlyOrInvalidReadingsAreIgnored() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 5)
    #expect(tracker.record(at: 4) == nil)
    #expect(tracker.record(at: .nan) == nil)
    #expect(tracker.record(at: .infinity) == nil)
    #expect(tracker.lastReading == 5)
    #expect(tracker.currentGap(at: 2) == 0)
}

@Test func logRowWritesEmptyCellsForUnknownValues() {
    let row = SpikeLogRow(elapsed: 12.04, podPower: 251.6, podSpeed: 3.456, powerAge: 0.42, podState: "connected", battery: 87)
    #expect(row.csvLine == "12.0,252,,3.46,,,0.4,connected,87")
    #expect(SpikeLogRow.header.split(separator: ",").count == row.csvLine.split(separator: ",", omittingEmptySubsequences: false).count)
}

@Test func logRowKeepsTheStateInOneCell() {
    let row = SpikeLogRow(elapsed: 1, podState: "lost,\nagain")
    #expect(row.csvLine == "1.0,,,,,,,lostagain,")
}

@Test func gapLineHasTheStartAndTheLength() {
    #expect(SpikeLogRow.gapLine(PowerGap(start: 61.25, length: 4.5)) == "gap,61.2,4.5")
}

@Test func finishClosesTheGapAfterTheLastReading() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    #expect(tracker.finish(at: 10) == PowerGap(start: 1, length: 9))
    #expect(tracker.gaps == [PowerGap(start: 1, length: 9)])
    #expect(tracker.maximumGap == 9)
}

@Test func finishWithoutReadingsReportsTheWholeSession() {
    var tracker = PowerGapTracker(limit: 3)
    #expect(tracker.finish(at: 10) == PowerGap(start: 0, length: 10))
    #expect(tracker.gaps == [PowerGap(start: 0, length: 10)])
}

@Test func finishWithinTheLimitReportsNoGap() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    tracker.record(at: 2)
    #expect(tracker.finish(at: 5) == nil)
    #expect(tracker.gaps.isEmpty)
    #expect(tracker.maximumGap == 3)
}

@Test func aFinishedTrackerIgnoresLaterCalls() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    tracker.finish(at: 10)
    #expect(tracker.finish(at: 20) == nil)
    #expect(tracker.record(at: 30) == nil)
    #expect(tracker.gaps == [PowerGap(start: 1, length: 9)])
    #expect(tracker.maximumGap == 9)
}

@Test func theOpenGapShowsOnlyAfterTheLimit() {
    var tracker = PowerGapTracker(limit: 3, startingAt: 9)
    tracker.record(at: 10)
    #expect(tracker.openGap(at: 12) == nil)
    #expect(tracker.openGap(at: 13) == nil)
    #expect(tracker.openGap(at: 24) == 14)
    #expect(tracker.gaps.isEmpty)
}

@Test func theTotalAddsTheClosedGapsAndTheOpenGap() {
    var tracker = PowerGapTracker(limit: 3)
    tracker.record(at: 1)
    tracker.record(at: 2)
    tracker.record(at: 30)
    tracker.record(at: 31)
    tracker.record(at: 32)
    tracker.record(at: 46)
    #expect(tracker.totalGapSeconds == 42)
    #expect(tracker.totalGapSeconds(at: 47) == 42)
    #expect(tracker.totalGapSeconds(at: 56) == 52)
}

@Test func shortDropsDoNotCountInTheTotal() {
    var tracker = PowerGapTracker(limit: 3)
    for time in [1.0, 3.0, 6.0, 8.0, 11.0] {
        tracker.record(at: time)
    }
    #expect(tracker.totalGapSeconds == 0)
}

@Test func aResumedRunStartsAtItsMovingTime() {
    var tracker = PowerGapTracker(limit: 3, startingAt: 1200)
    #expect(tracker.openGap(at: 1202) == nil)
    #expect(tracker.record(at: 1201) == nil)
    #expect(tracker.totalGapSeconds == 0)
    #expect(PowerGapTracker(startingAt: -4).lastReading == 0)
    #expect(PowerGapTracker(startingAt: .nan).lastReading == 0)
}

@Test func theFinishClosesTheOpenGapIntoTheTotal() {
    var tracker = PowerGapTracker(limit: 3, startingAt: 99)
    tracker.record(at: 100)
    tracker.finish(at: 114)
    #expect(tracker.totalGapSeconds == 14)
    #expect(tracker.openGap(at: 200) == nil)
    #expect(tracker.totalGapSeconds(at: 200) == 14)
}

@Test func aRestoredTrackerKeepsTheGapsAndTheLastReading() {
    var tracker = PowerGapTracker(
        limit: 3,
        gaps: [PowerGap(start: 40, length: 10), PowerGap(start: 5, length: 2), PowerGap(start: 12, length: .nan)],
        lastReading: 30
    )
    #expect(tracker.gaps == [PowerGap(start: 40, length: 10)])
    #expect(tracker.lastReading == 50)
    #expect(tracker.maximumGap == 10)
    #expect(tracker.totalGapSeconds(at: 52) == 10)
    #expect(tracker.record(at: 58) == PowerGap(start: 50, length: 8))
    #expect(tracker.totalGapSeconds == 18)
}
