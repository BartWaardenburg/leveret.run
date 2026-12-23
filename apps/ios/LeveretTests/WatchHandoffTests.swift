import Foundation
import LeveretCore
import LeveretDevice
import Testing
@testable import Leveret

/// The credential that is on its way to the watch when the runner unpairs the watch on the watch.
@MainActor
@Suite struct WatchHandoffTests {
    private static let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

    /// A phone with a credential for the watch session `w1` that waits in the queue of the system.
    private func withWaitingCredential(
        watchWasUnpaired: Bool = false, _ body: @MainActor (TestPhone, FakeServer, FakeWatchLinkPair, PhoneWatchLink) async throws -> Void
    ) async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            server.accounts["a"]?.sessions = [
                AccountSession(id: "w1", label: "Watch", scope: .watch, createdAt: 1, lastSeenAt: 1, expiresAt: Self.nowMs + 86_400_000, current: false)
            ]
            let pending = PendingWatchHandoff(
                handoffId: "h1", deviceId: "w1", deviceLabel: "Watch", startedAtMs: Self.nowMs, expiresAtMs: Self.nowMs + 86_400_000,
                watchWasUnpaired: watchWasUnpaired
            )
            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let link = PhoneWatchLink(session: pair.phone)
            phone.model.setPendingHandoff(pending)
            link.start(model: phone.model)
            pair.watch.activate()
            pair.phone.holdsDelivery = true
            let credential = WatchCredentialHandoff(
                handoffId: "h1", sessionToken: "secret", userId: "user-a", deviceId: "w1", apiBaseURL: server.baseURL.absoluteString,
                expiresAtMs: pending.expiresAtMs, startedAtMs: pending.startedAtMs
            )
            pair.phone.sendQueued(try #require(WatchLinkEnvelope.encode(.credential(credential))))
            try await body(phone, server, pair, link)
        }
    }

    private func reportUnpaired(_ pair: FakeWatchLinkPair) throws {
        let status = WatchLinkStatus(
            ownerId: nil, needsCredential: false, heldRunIds: [], heldGeneratedAtMs: nil, pendingUploads: 0,
            appliedSettingsSeq: nil, deviceLabel: "Watch", generatedAtMs: Self.nowMs + 1000
        )
        try pair.watch.updateContext(try #require(WatchLinkEnvelope.encode(.status(status))))
    }

    /// `true` when a credential reaches the watch after the system delivers the queue.
    private func credentialArrives(_ pair: FakeWatchLinkPair) -> Bool {
        _ = pair.watch.drain()
        pair.phone.release()
        return pair.watch.drain().contains { if case .queued = $0 { true } else { false } }
    }

    @Test func anUnpairingOnTheWatchStopsTheCredential() async throws {
        try await withWaitingCredential { phone, server, pair, _ in
            let model = phone.model
            try reportUnpaired(pair)
            try await eventually("revoke") { server.accounts["a"]?.sessions.isEmpty == true && model.watchLink.unrevokedIds.isEmpty }
            #expect(model.watchLink.pendingHandoff == nil && model.watchLink.autoPairDeclined)
            #expect(!credentialArrives(pair))
            await model.refresh()
            #expect(model.watch == nil)
        }
    }

    @Test func aFailedRevokeOfTheCredentialGoesAgain() async throws {
        try await withWaitingCredential { phone, server, pair, link in
            let model = phone.model
            server.failures["DELETE /account/sessions/"] = .status(500)
            try reportUnpaired(pair)
            try await eventually("waiting revoke") { model.watchLink.unrevokedIds == ["w1"] && model.watchLink.pendingHandoff == nil }
            // The session is still on the server, but it is no pairing.
            await model.refresh()
            #expect(model.watch == nil)
            await phone.relaunch()
            #expect(phone.model.watchLink.unrevokedIds == ["w1"])

            server.failures = [:]
            let next = PhoneWatchLink(session: FakeWatchLinkPair(inbox: phone.folder).phone)
            next.start(model: phone.model)
            next.watchSessionsRead()
            try await eventually("revoke") { phone.model.watchLink.unrevokedIds.isEmpty }
            #expect(server.accounts["a"]?.sessions.isEmpty == true)
            withExtendedLifetime(link) {}
        }
    }

    @Test func aSignOutSendsTheWaitingRevokes() async throws {
        try await withWaitingCredential { phone, server, pair, _ in
            server.failures["DELETE /account/sessions/"] = .status(500)
            try reportUnpaired(pair)
            try await eventually("waiting revoke") { phone.model.watchLink.unrevokedIds == ["w1"] }
            server.failures = [:]
            phone.model.signOut()
            try await eventually("revoke") { server.accounts["a"]?.sessions.isEmpty == true }
        }
    }

    @Test func aRevokeWithoutAnAnswerDoesNotStopTheLogout() async throws {
        try await withWaitingCredential { phone, server, pair, _ in
            server.failures["DELETE /account/sessions/"] = .status(500)
            try reportUnpaired(pair)
            try await eventually("waiting revoke") { phone.model.watchLink.unrevokedIds == ["w1"] }
            server.failures = [:]
            let token = try #require(phone.model.session?.token)
            server.hold("DELETE /account/sessions/")
            phone.model.signOut()
            try await eventually("logout") { server.tokens[token] == nil }
        }
    }

    /// The runner paired the unpaired watch with the button. The watch reports its old state until it has the credential.
    @Test func aWatchThatWasUnpairedBeforeGetsItsCredential() async throws {
        try await withWaitingCredential(watchWasUnpaired: true) { phone, _, pair, _ in
            try reportUnpaired(pair)
            try await eventually("status") { phone.model.watchLink.status != nil }
            #expect(phone.model.watchLink.pendingHandoff != nil)
            #expect(credentialArrives(pair))
        }
    }
}
