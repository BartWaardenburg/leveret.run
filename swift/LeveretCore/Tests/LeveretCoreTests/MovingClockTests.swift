import Foundation
import LeveretCore
import Testing

private let wallStart = Date(timeIntervalSince1970: 1_797_408_000)

private func at(_ second: Double) -> Date {
    wallStart.addingTimeInterval(second)
}

@Test func theClockCountsOnlyTheRunningSegments() {
    var clock = MovingClock()
    #expect(clock.seconds(at: at(5)) == 0)
    clock.start(at: at(0))
    #expect(clock.seconds(at: at(10)) == 10)
    clock.stop(at: at(10))
    #expect(clock.seconds(at: at(40)) == 10)
    clock.start(at: at(40))
    clock.start(at: at(45))
    #expect(clock.seconds(at: at(45)) == 15)
    #expect(clock.seconds(at: at(39)) == 10)
}

@Test func aClockAfterAnInterruptionStartsAtItsBase() {
    var clock = MovingClock(base: 1200)
    #expect(!clock.isRunning)
    clock.start(at: at(0))
    #expect(clock.isRunning)
    #expect(clock.seconds(at: at(3)) == 1203)
    #expect(MovingClock(base: .nan).base == 0)
    #expect(MovingClock(base: -4).base == 0)
}

@Test func readingsWithoutABreakGiveNoGapWhenTheSamplesAreLate() {
    var clock = MovingClock()
    clock.start(at: at(0))
    var tracker = PowerGapTracker(limit: 3)
    // The pod sends a reading each second. The samples come at 1, 2, 7 and 15 seconds: the main thread was busy.
    let samples: Set<Int> = [1, 2, 7, 15]
    for second in 1...15 {
        let reading = Double(second) - 0.2
        #expect(tracker.record(at: clock.seconds(at: at(reading))) == nil)
        if samples.contains(second) {
            #expect(tracker.openGap(at: clock.seconds(at: at(Double(second)))) == nil)
        }
    }
    #expect(tracker.gaps.isEmpty)
    #expect(tracker.totalGapSeconds(at: clock.seconds(at: at(15))) == 0)
}

@Test func aLateSampleStillShowsARealGap() {
    var clock = MovingClock()
    clock.start(at: at(0))
    var tracker = PowerGapTracker(limit: 3)
    for second in 1...5 {
        tracker.record(at: clock.seconds(at: at(Double(second))))
    }
    // The pod sends nothing from 5 to 15 seconds, and the next sample comes at 12 seconds.
    #expect(tracker.openGap(at: clock.seconds(at: at(12))) == 7)
    let gap = tracker.record(at: clock.seconds(at: at(15)))
    #expect(gap == PowerGap(start: 5, length: 10))
}

@Test func aReadingDuringAPauseCountsAtTheMovingTimeOfThePause() {
    var clock = MovingClock()
    clock.start(at: at(0))
    var tracker = PowerGapTracker(limit: 3)
    for second in 1...10 {
        tracker.record(at: clock.seconds(at: at(Double(second))))
    }
    clock.stop(at: at(10))
    tracker.record(at: clock.seconds(at: at(70)))
    clock.start(at: at(80))
    #expect(tracker.openGap(at: clock.seconds(at: at(81))) == nil)
    #expect(tracker.gaps.isEmpty)
}
