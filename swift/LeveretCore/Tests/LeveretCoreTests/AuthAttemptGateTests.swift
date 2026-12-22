import Foundation
import LeveretCore
import Testing

@Test func aResultOfTheLatestAttemptInTheSameSessionApplies() {
    var gate = AuthAttemptGate()
    let attempt = gate.begin(sessionEpoch: 3)
    #expect(gate.isCurrent(attempt, sessionEpoch: 3))
}

@Test func aVerifyThatEndsAfterASignOutIsDiscarded() {
    var gate = AuthAttemptGate()
    let attempt = gate.begin(sessionEpoch: 3)
    // The sign-out loads the demo, and the demo load starts session 4.
    #expect(!gate.isCurrent(attempt, sessionEpoch: 4))
}

@Test func aLaterAttemptDiscardsTheResultOfTheEarlierOne() {
    var gate = AuthAttemptGate()
    let first = gate.begin(sessionEpoch: 3)
    let second = gate.begin(sessionEpoch: 3)
    #expect(first != second)
    #expect(!gate.isCurrent(first, sessionEpoch: 3))
    #expect(gate.isCurrent(second, sessionEpoch: 3))

    gate.end(first)
    #expect(gate.isCurrent(second, sessionEpoch: 3))
    gate.end(second)
    #expect(!gate.isCurrent(second, sessionEpoch: 3))
}
