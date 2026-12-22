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

private func status(owner: String?, held: [String] = [], set: [String]? = nil, routes: [String]? = nil) -> WatchLinkStatus {
    WatchLinkStatus(
        ownerId: owner, needsCredential: false, heldRunIds: held, heldGeneratedAtMs: nil, pendingUploads: 0, appliedSettingsSeq: nil,
        deviceLabel: "Apple Watch", generatedAtMs: 0, routeHashes: routes, preparedRunSetIds: set
    )
}

private func plannedRun(revision: Int) -> ScheduledRun {
    ScheduledRun(
        id: "a", date: "2026-12-22", source: .saved(workoutId: "w"), workout: WorkoutTitle(name: "Easy", family: .easy),
        routeId: "heath", revision: revision
    )
}

@Test func aRunIsOnTheWatchOnlyAfterItsReceipt() {
    let hashes = ["sr.a.2": "hash-1"]
    var state = WatchRelayState.empty
    #expect(!state.holds(plannedRun(revision: 2)) && !state.holdsRoute(of: plannedRun(revision: 2), hashes: hashes))
    state.report(status(owner: "me", set: ["sr.a.2"], routes: []), accountId: "me")
    #expect(state.holds(plannedRun(revision: 2)) && !state.holdsRoute(of: plannedRun(revision: 2), hashes: hashes))
    state.report(status(owner: "me", set: ["sr.a.2"], routes: ["hash-1"]), accountId: "me")
    #expect(state.holdsRoute(of: plannedRun(revision: 2), hashes: hashes))
    // After an edit the watch holds the older revision until the next status.
    #expect(!state.holds(plannedRun(revision: 3)) && !state.holdsRoute(of: plannedRun(revision: 3), hashes: hashes))
}

@Test func aWatchBuildWithoutTheRunSetReportsItsHeldRuns() {
    var state = WatchRelayState.empty
    state.report(status(owner: "me", held: ["sr.a.2"]), accountId: "me")
    #expect(state.holds(plannedRun(revision: 2)))
    // A build that reads the set reports the set, also when the older list is longer.
    state.report(status(owner: "me", held: ["sr.a.2"], set: []), accountId: "me")
    #expect(!state.holds(plannedRun(revision: 2)))
}

@Test func theReceiptOfAnotherAccountDoesNotCount() {
    let receipt = status(owner: "me", set: ["sr.a.2"], routes: ["hash-1"])
    for accountId in ["other", nil] {
        var state = WatchRelayState(heldRunIds: ["sr.a.2"], routeHashes: ["hash-1"])
        state.report(receipt, accountId: accountId)
        #expect(state == .empty)
    }
    var state = WatchRelayState(heldRunIds: ["sr.a.2"])
    state.report(status(owner: nil, set: ["sr.a.2"]), accountId: nil)
    #expect(state == .empty)
}
