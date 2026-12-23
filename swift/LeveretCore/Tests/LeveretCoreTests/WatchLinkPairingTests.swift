import Foundation
import LeveretCore
import Testing

private let now: Int64 = 1_800_000_000_000
private let day: Int64 = 24 * 60 * 60 * 1000

private func status(owner: String?, needsCredential: Bool) -> WatchLinkStatus {
    WatchLinkStatus(
        ownerId: owner, needsCredential: needsCredential, heldRunIds: [], heldGeneratedAtMs: nil, pendingUploads: 0,
        appliedSettingsSeq: nil, deviceLabel: "Apple Watch", generatedAtMs: now
    )
}

private func facts(
    isLive: Bool = true,
    userId: String? = "u1",
    isActivated: Bool = true,
    hasCounterpart: Bool = true,
    status: WatchLinkStatus? = status(owner: nil, needsCredential: true),
    expiresAtMs: Int64? = nil,
    declined: Bool = false,
    pending: Bool = false
) -> WatchPairingFacts {
    WatchPairingFacts(
        isLive: isLive, phoneUserId: userId, isActivated: isActivated, hasCounterpart: hasCounterpart, status: status,
        pairedWatchExpiresAtMs: expiresAtMs, autoPairDeclined: declined, hasPendingHandoff: pending, nowMs: now
    )
}

@Test func anUnpairedWatchThatAsksGetsAPairing() {
    #expect(WatchPairingPlan.decide(facts()) == .pair)
}

@Test func eachStartConditionIsNeeded() {
    #expect(WatchPairingPlan.decide(facts(isLive: false)) == .none)
    #expect(WatchPairingPlan.decide(facts(userId: nil)) == .none)
    #expect(WatchPairingPlan.decide(facts(userId: "")) == .none)
    #expect(WatchPairingPlan.decide(facts(isActivated: false)) == .none)
    #expect(WatchPairingPlan.decide(facts(hasCounterpart: false)) == .none)
    #expect(WatchPairingPlan.decide(facts(status: nil)) == .none)
    #expect(WatchPairingPlan.decide(facts(status: status(owner: nil, needsCredential: false))) == .none)
    #expect(WatchPairingPlan.decide(facts(pending: true)) == .none)
}

@Test func theDeclineFlagStopsTheAutomaticPairing() {
    let declined = facts(declined: true)
    #expect(WatchPairingPlan.decide(declined) == .none)
    #expect(WatchPairingPlan.canHandOff(declined))
    let paired = status(owner: "u1", needsCredential: false)
    #expect(WatchPairingPlan.decide(facts(status: paired, expiresAtMs: now + day, declined: true)) == .none)
}

@Test func aPairingThatEndsWithin7DaysGetsARenewal() {
    let paired = status(owner: "u1", needsCredential: false)
    #expect(WatchPairingPlan.decide(facts(status: paired, expiresAtMs: now + 6 * day)) == .renew)
    #expect(WatchPairingPlan.decide(facts(status: paired, expiresAtMs: now + 8 * day)) == .none)
}

@Test func aWatchThatAsksWaitsUntilThePhoneKnowsWhyItsSessionEnded() {
    let asks = status(owner: nil, needsCredential: true)
    #expect(WatchPairingPlan.decide(facts(status: asks, expiresAtMs: now - day)) == .none)
    #expect(WatchPairingPlan.decide(facts(status: asks, expiresAtMs: now + day)) == .none)
}

@Test func aSessionThatIsGoneAfterItsEndIsAnExpiry() {
    #expect(WatchPairingPlan.hasEnded(expiresAtMs: now, nowMs: now))
    // The clock of the phone can be some minutes behind the clock of the server.
    #expect(WatchPairingPlan.hasEnded(expiresAtMs: now + 4 * 60_000, nowMs: now))
    #expect(!WatchPairingPlan.hasEnded(expiresAtMs: now + 6 * 60_000, nowMs: now))
    #expect(!WatchPairingPlan.hasEnded(expiresAtMs: nil, nowMs: now))
}

@Test func aWatchOfAnotherOwnerGetsNoRenewal() {
    let other = status(owner: "u2", needsCredential: false)
    #expect(WatchPairingPlan.decide(facts(status: other, expiresAtMs: now + day)) == .none)
}

@Test func onlyANewUnpairingOnTheWatchWithdrawsAHandoff() {
    let unpaired = status(owner: nil, needsCredential: false)
    #expect(WatchPairingPlan.isWithdrawn(by: unpaired, watchWasUnpaired: false))
    #expect(!WatchPairingPlan.isWithdrawn(by: unpaired, watchWasUnpaired: true))
    #expect(!WatchPairingPlan.isWithdrawn(by: nil, watchWasUnpaired: false))
    #expect(!WatchPairingPlan.isWithdrawn(by: status(owner: nil, needsCredential: true), watchWasUnpaired: false))
    #expect(!WatchPairingPlan.isWithdrawn(by: status(owner: "u1", needsCredential: false), watchWasUnpaired: false))
}

@Test func aHandoffWithoutAnswerTurnsStaleAfter15Minutes() {
    let pending = PendingWatchHandoff(handoffId: "h", deviceId: "d", deviceLabel: "W", startedAtMs: now, expiresAtMs: now + 30 * day)
    #expect(!WatchPairingPlan.isStale(pending, nowMs: now + 14 * 60_000))
    #expect(WatchPairingPlan.isStale(pending, nowMs: now + 16 * 60_000))
}

@Test func eachOutcomeMapsToItsAction() {
    let pending = PendingWatchHandoff(
        handoffId: "h", deviceId: "d-new", deviceLabel: "W", startedAtMs: now, expiresAtMs: now + day, replacesDeviceId: "d-old"
    )
    #expect(WatchPairingPlan.action(for: WatchCredentialResult(handoffId: "h", outcome: .accepted), pending: pending)
        == .adopt(revokeReplaced: "d-old"))
    for outcome in [WatchCredentialResult.Outcome.serverMismatch, .ownerMismatch, .expired, .keychainFailed] {
        #expect(WatchPairingPlan.action(for: WatchCredentialResult(handoffId: "h", outcome: outcome), pending: pending)
            == .revoke(deviceId: "d-new", reason: outcome.message))
    }
    #expect(WatchPairingPlan.action(for: WatchCredentialResult(handoffId: "other", outcome: .accepted), pending: pending) == .ignore)
    #expect(WatchPairingPlan.action(for: WatchCredentialResult(handoffId: "h", outcome: .accepted), pending: nil) == .ignore)
}

// MARK: Watch checks

private func handoff(server: String = "https://leveret.run/api", user: String = "u1", expires: Int64 = now + day) -> WatchCredentialHandoff {
    WatchCredentialHandoff(handoffId: "h", sessionToken: "t", userId: user, deviceId: "d", apiBaseURL: server, expiresAtMs: expires)
}

@Test func theWatchAcceptsACredentialOfItsServerAndOwner() {
    #expect(WatchPairingPlan.check(handoff(), buildServer: "https://leveret.run/api/", ownerId: nil, nowMs: now) == nil)
    #expect(WatchPairingPlan.check(handoff(), buildServer: "HTTPS://Leveret.run/api", ownerId: "u1", nowMs: now) == nil)
    #expect(WatchPairingPlan.check(handoff(), buildServer: nil, ownerId: nil, nowMs: now) == nil)
}

@Test func theWatchRefusesACredentialOfAnotherServer() {
    #expect(WatchPairingPlan.check(handoff(), buildServer: "https://evil.example/api", ownerId: nil, nowMs: now) == .serverMismatch)
    #expect(WatchPairingPlan.check(handoff(server: "file:///tmp"), buildServer: nil, ownerId: nil, nowMs: now) == .serverMismatch)
}

@Test func theWatchRefusesAnExpiredCredential() {
    #expect(WatchPairingPlan.check(handoff(expires: now), buildServer: nil, ownerId: nil, nowMs: now) == .expired)
}

@Test func theWatchRefusesACredentialOfAnotherOwner() {
    #expect(WatchPairingPlan.check(handoff(user: "u2"), buildServer: nil, ownerId: "u1", nowMs: now) == .ownerMismatch)
}
