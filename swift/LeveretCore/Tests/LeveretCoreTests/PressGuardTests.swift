import LeveretCore
import Testing

/// The times of `presses` that count.
private func counted(_ presses: [Double]) -> [Double] {
    var pressGuard = PressGuard()
    return presses.filter { pressGuard.accepts(at: $0) }
}

@Test func aSecondPressInsideOneSecondDoesNotCount() {
    #expect(counted([100, 100.4, 100.99, 101]) == [100, 101])
}

@Test func aRowOfFastPressesCountsAgainAfterOneSecond() {
    #expect(counted([0, 0.5, 1, 1.5, 2]) == [0, 1, 2])
}

@Test func aClockThatGoesBackDoesNotBlockThePress() {
    #expect(counted([100, 40]) == [100, 40])
}
