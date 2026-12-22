import Foundation
import LeveretCore
import Testing

@Test func theEmptyStateHasNoRelayAndNoHeldRuns() {
    #expect(WatchRelayState.empty.relay == nil)
    #expect(WatchRelayState.empty.heldRunIds.isEmpty)
}

@Test func aResetToEmptyForgetsTheHeldRuns() {
    var state = WatchRelayState(heldRunIds: ["run-1", "run-2"])
    #expect(state != .empty)
    state = .empty
    #expect(state == .empty)
}
