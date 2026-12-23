import Foundation
import LeveretCore
import LeveretDevice
import Testing
@testable import Leveret

/// The decline, the waiting handoff and the waiting revokes of an account, after a revoke and after a new sign-in.
@MainActor
@Suite struct WatchRecordTests {
    private static let nowMs = Int64(Sample.now.timeIntervalSince1970 * 1000)
    /// A handoff that waits. The link compares it with the clock of the device.
    private static let pending = PendingWatchHandoff(
        handoffId: "h1", deviceId: "w2", deviceLabel: "Watch", startedAtMs: Int64(Date().timeIntervalSince1970 * 1000),
        expiresAtMs: nowMs + 86_400_000, watchWasUnpaired: true
    )
    private static let revokePath = "DELETE /account/sessions/"
    private static let sessionsPath = "GET /account/sessions"

    private static func watchSession(_ id: String) -> AccountSession {
        AccountSession(id: id, label: "Label \(id)", scope: .watch, createdAt: 1, lastSeenAt: 1, expiresAt: nowMs + 86_400_000, current: false)
    }

    private static func status(needsCredential: Bool) -> WatchLinkStatus {
        WatchLinkStatus(
            ownerId: nil, needsCredential: needsCredential, heldRunIds: [], heldGeneratedAtMs: nil, pendingUploads: 0,
            appliedSettingsSeq: nil, deviceLabel: "Watch", generatedAtMs: nowMs
        )
    }

    /// What the phone does about a watch that asks for a credential.
    private static func decision(_ model: LeveretPhoneModel) -> WatchPairingDecision {
        model.setWatchLinkState(WatchLinkState(isActivated: true, hasCounterpart: true, isReachable: true))
        model.setWatchStatus(status(needsCredential: true))
        return WatchPairingPlan.decide(model.watchPairingFacts)
    }

    /// The watch link of the present store of a phone.
    @MainActor private struct Link {
        let pair: FakeWatchLinkPair
        let link: PhoneWatchLink
        let bridges: TestBridges

        init(_ phone: TestPhone) {
            pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            pair.phone.holdsDelivery = true
            link = PhoneWatchLink(session: pair.phone)
            bridges = TestBridges(link, to: phone.model)
            link.start(model: phone.model)
            pair.watch.activate()
        }

        /// Puts the credential of ``WatchRecordTests/pending`` in the queue of the system.
        func queueCredential(server: FakeServer) throws {
            let credential = WatchCredentialHandoff(
                handoffId: pending.handoffId, sessionToken: "secret", userId: "a", deviceId: pending.deviceId,
                apiBaseURL: server.baseURL.absoluteString, expiresAtMs: pending.expiresAtMs, startedAtMs: pending.startedAtMs
            )
            pair.phone.sendQueued(try #require(WatchLinkEnvelope.encode(.credential(credential))))
        }

        /// `true` when a credential reaches the watch after the system delivers the queue.
        func credentialArrives() -> Bool {
            _ = pair.watch.drain()
            pair.phone.release()
            return pair.watch.drain().contains { if case .queued = $0 { true } else { false } }
        }

        func answer(_ outcome: WatchCredentialResult.Outcome) throws {
            let result = WatchCredentialResult(handoffId: pending.handoffId, outcome: outcome)
            pair.watch.sendQueued(try #require(WatchLinkEnvelope.encode(.credentialResult(result))))
        }
    }

    // MARK: A revoke on the phone

    /// The phone lists the session of a watch that it did not take as its paired watch.
    @Test func aRevokeOfTheLastWatchDeclinesWithoutAPairedWatch() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.accounts["a"]?.sessions = [Self.watchSession("w1")]
            model.setWatchPairing(true, message: nil)
            await model.loadAccount()
            model.setWatchPairing(false, message: nil)
            #expect(model.watch == nil)
            #expect(await model.revokeSession(id: "w1"))
            #expect(model.watchLink.autoPairDeclined)
            #expect(Self.decision(model) == .none)
        }
    }

    @Test(arguments: [false, true])
    func aRevokeOfTheWaitingSessionStopsTheHandoff(hasPairedWatch: Bool) async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = hasPairedWatch ? [Self.watchSession("w1")] : []
            await phone.signIn(as: "a")
            let link = Link(phone)
            model.setPendingHandoff(Self.pending)
            try link.queueCredential(server: server)
            server.accounts["a"]?.sessions.append(Self.watchSession("w2"))
            await model.loadAccount()

            #expect(await model.revokeSession(id: "w2"))
            #expect(model.watchLink.pendingHandoff == nil && model.watchLink.autoPairDeclined)
            #expect(model.watch?.deviceId == (hasPairedWatch ? "w1" : nil))
            #expect(!link.credentialArrives())
            try await eventually("no waiting revoke") { model.watchLink.unrevokedIds.isEmpty }
            #expect(Self.decision(model) == .none)
        }
    }

    /// The new session of a renewal must not pair the watch that the runner just revoked.
    @Test func aRevokeOfThePairedWatchStopsItsRenewal() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.watchSession("w1")]
            await phone.signIn(as: "a")
            await model.loadAccount()
            let link = Link(phone)
            model.setPendingHandoff(Self.pending)
            try link.queueCredential(server: server)
            server.accounts["a"]?.sessions.append(Self.watchSession("w2"))

            #expect(await model.revokeSession(id: "w1"))
            #expect(model.watch == nil && model.watchLink.pendingHandoff == nil && model.watchLink.autoPairDeclined)
            #expect(!link.credentialArrives())
            try await eventually("revoke of the new session") { server.accounts["a"]?.sessions.isEmpty == true }
        }
    }

    @Test func aScheduledDeletionStopsTheHandoffWithoutAPairedWatch() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let link = Link(phone)
            model.setPendingHandoff(Self.pending)
            try link.queueCredential(server: server)
            let counts = AccountDeletionCounts(runs: 1, routes: 1, stretches: 0, shoes: 0, sessions: 2)
            server.storedAnswers["POST /account/deletion"] = try JSONEncoder().encode(
                AccountDeletionStatus(scheduledFor: "2027-01-05T10:00:00.000Z", counts: counts)
            )
            #expect(await model.scheduleDeletion())
            #expect(model.watchLink.pendingHandoff == nil && model.watchLink.autoPairDeclined)
            #expect(!link.credentialArrives())
            #expect(Self.decision(model) == .none)
        }
    }

    /// The answers of the three pairing requests, for the watch session `w9`.
    private func answerPairing(_ server: FakeServer) {
        server.storedAnswers["POST /auth/watch/code"] = Data(#"{"code":"K7QMW2","pollSecret":"s","expiresAt":1900000000000}"#.utf8)
        server.storedAnswers["POST /auth/watch/claim"] = Data(#"{"ok":true,"deviceId":"w9","deviceLabel":"Watch","expiresAt":1900000000000}"#.utf8)
        server.storedAnswers["POST /auth/watch/poll"] = Data(#"{"status":"claimed","sessionToken":"secret","userId":"a"}"#.utf8)
        server.accounts["a"]?.sessions.append(Self.watchSession("w9"))
    }

    @Test(arguments: [false, true])
    func aPairingEndsWithACredentialUnlessTheRunnerRevokesTheWatch(isRevoked: Bool) async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.watchSession("w1")]
            await phone.signIn(as: "a")
            await model.loadAccount()
            let link = Link(phone)
            try await eventually("link") { model.watchLink.link.isActivated }
            answerPairing(server)
            server.hold("POST /auth/watch/poll")
            let pairing = Task { await model.bridges?.pairWatchFromPhone() }
            try await server.holding("POST /auth/watch/poll")
            if isRevoked { #expect(await model.revokeSession(id: "w1")) }
            server.release("POST /auth/watch/poll")
            let error = await pairing.value ?? nil

            #expect((error != nil) == isRevoked)
            #expect((model.watchLink.pendingHandoff == nil) == isRevoked)
            #expect(link.credentialArrives() == !isRevoked)
            #expect(server.accounts["a"]?.sessions.contains { $0.id == "w9" } == !isRevoked)
        }
    }

    @Test func aPairingOfAnEarlierSessionWaitsForItsRevoke() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let token = try #require(model.session?.token)
            let link = Link(phone)
            try await eventually("link") { model.watchLink.link.isActivated }
            answerPairing(server)
            server.hold("POST /auth/watch/poll")
            let pairing = Task { await model.bridges?.pairWatchFromPhone() }
            try await server.holding("POST /auth/watch/poll")
            server.tokens[token] = nil
            server.failures[Self.revokePath] = .status(500)
            await phone.signIn(as: "a")
            server.release("POST /auth/watch/poll")
            _ = await pairing.value
            #expect(model.watchLink.unrevokedIds == ["w9"])
            await model.refresh()
            #expect(model.watch == nil)
            withExtendedLifetime(link) {}
        }
    }

    // MARK: A new sign-in

    /// Signs in as `a` with a decline, a waiting handoff and a revoke of `w1` that the server refused.
    private func leaveWaitingRevoke(_ phone: TestPhone, _ server: FakeServer, handoff: Bool = false) async throws -> String {
        await phone.signIn(as: "a")
        server.accounts["a"]?.sessions = [Self.watchSession("w1")] + (handoff ? [Self.watchSession("w2")] : [])
        server.failures[Self.revokePath] = .status(500)
        phone.model.setAutoPairDeclined(true)
        phone.model.setWaitsForRevoke("w1", true)
        if handoff { phone.model.setPendingHandoff(Self.pending) }
        await phone.model.refresh()
        #expect(phone.model.watch == nil && phone.model.watchLink.unrevokedIds == ["w1"])
        return try #require(phone.model.session?.token)
    }

    private func isClean(_ link: PhoneWatchLinkState) -> Bool {
        link.unrevokedIds.isEmpty && link.pendingHandoff == nil && !link.autoPairDeclined
    }

    @Test(arguments: [false, true])
    func theSameAccountKeepsTheRecordAfterAnExpiredSession(restarts: Bool) async throws {
        try await withPhone { phone, server in
            let old = try await leaveWaitingRevoke(phone, server)
            let declinedAtMs = phone.model.watchLink.autoPairDeclinedAtMs
            server.tokens[old] = nil
            await phone.model.refresh()
            #expect(phone.model.signInRequired)
            if restarts { await phone.relaunch() }

            await phone.signIn(as: "a")
            #expect(phone.model.watchLink.unrevokedIds == ["w1"])
            #expect(phone.model.watchLink.autoPairDeclinedAtMs == declinedAtMs)
            #expect(phone.model.watch == nil)
            #expect(Self.decision(phone.model) == .none)

            server.failures = [:]
            await phone.model.refresh()
            #expect(server.accounts["a"]?.sessions.isEmpty == true && phone.model.watchLink.unrevokedIds.isEmpty)
            #expect(phone.model.watch == nil && phone.model.watchLink.autoPairDeclined)
        }
    }

    @Test func theNewTokenSendsTheRevokesBeforeThePhoneReadsTheSessions() async throws {
        try await withPhone { phone, server in
            let old = try await leaveWaitingRevoke(phone, server)
            server.tokens[old] = nil
            server.failures = [:]
            let sent = server.requests.count
            await phone.signIn(as: "a")
            let requests = server.requests.dropFirst(sent)
            let revoke = try #require(requests.firstIndex { $0.key == "\(Self.revokePath)w1" })
            let read = try #require(requests.firstIndex { $0.key == Self.sessionsPath })
            #expect(revoke < read && requests[revoke].token == phone.model.session?.token)
            #expect(phone.model.accountSessions.isEmpty && phone.model.watch == nil)
        }
    }

    @Test func theAnswerOfTheWatchCountsAfterANewSignInOfTheSameAccount() async throws {
        try await withPhone { phone, server in
            let old = try await leaveWaitingRevoke(phone, server, handoff: true)
            let link = Link(phone)
            try link.queueCredential(server: server)
            server.tokens[old] = nil
            await phone.signIn(as: "a")
            #expect(phone.model.watchLink.pendingHandoff == Self.pending)
            #expect(link.credentialArrives())
            try link.answer(.accepted)
            try await eventually("pairing") { phone.model.watch?.deviceId == "w2" }
            #expect(phone.model.watchLink.pendingHandoff == nil)
        }
    }

    @Test(arguments: [false, true])
    func anotherAccountGetsNothingOfTheRecord(oldTokenWorks: Bool) async throws {
        try await withPhone { phone, server in
            let old = try await leaveWaitingRevoke(phone, server, handoff: true)
            let link = Link(phone)
            try link.queueCredential(server: server)
            // The same identifiers on the other account show a request that goes to the wrong one.
            server.accounts["b"]?.sessions = [Self.watchSession("w1")]
            server.failures = [:]
            if !oldTokenWorks { server.tokens[old] = nil }
            let sent = server.requests.count
            await phone.signIn(as: "b")
            #expect(isClean(phone.model.watchLink))
            #expect(phone.model.watch?.deviceId == "w1")
            #expect(!link.credentialArrives())
            let revokes = { server.requests.dropFirst(sent).filter { $0.key.hasPrefix(Self.revokePath) } }
            try await eventually("one try for each session") { revokes().count == 2 }
            #expect(revokes().allSatisfy { $0.token == old })
            #expect(server.accounts["a"]?.sessions.isEmpty == oldTokenWorks)
            #expect(server.accounts["b"]?.sessions.count == 1)
            await phone.relaunch()
            #expect(isClean(phone.model.watchLink))
        }
    }

    // MARK: A manual token

    @Test(arguments: [false, true])
    func aManualTokenOfTheSameAccountGetsTheRecordBack(restarts: Bool) async throws {
        try await withPhone { phone, server in
            let old = try await leaveWaitingRevoke(phone, server)
            server.tokens[old] = nil
            server.failures["GET /auth/session"] = .status(500)
            #expect(await phone.model.connect(server: server.baseURL.absoluteString, token: "code-a"))
            // The account is not known, so the phone takes no watch and shows no value of an account.
            #expect(phone.model.session?.userId == nil)
            #expect(phone.model.watch == nil && isClean(phone.model.watchLink))
            if restarts { await phone.relaunch() }
            #expect(phone.model.watch == nil)

            server.failures["GET /auth/session"] = nil
            await phone.model.refresh()
            #expect(phone.model.session?.userId == "a")
            #expect(phone.model.watchLink.unrevokedIds == ["w1"] && phone.model.watchLink.autoPairDeclined)
            #expect(phone.model.watch == nil)

            server.failures = [:]
            await phone.relaunch()
            #expect(server.accounts["a"]?.sessions.isEmpty == true && phone.model.watchLink.unrevokedIds.isEmpty)
            #expect(phone.model.watch == nil && phone.model.watchLink.autoPairDeclined)
        }
    }

    @Test(arguments: [false, true])
    func aManualTokenOfAnotherAccountGetsNothingOfTheRecord(restarts: Bool) async throws {
        try await withPhone { phone, server in
            let old = try await leaveWaitingRevoke(phone, server, handoff: true)
            var link = Link(phone)
            server.accounts["b"]?.sessions = [Self.watchSession("w1")]
            server.failures = ["GET /auth/session": .status(500)]
            let sent = server.requests.count
            #expect(await phone.model.connect(server: server.baseURL.absoluteString, token: "code-b"))
            // The old token still works, so the waiting revoke goes now. The handoff waits for the name of the account.
            try await eventually("revoke") { server.accounts["a"]?.sessions.map(\.id) == ["w2"] }
            if restarts {
                await phone.relaunch()
                link = Link(phone)
            }
            try link.queueCredential(server: server)
            server.failures = [:]
            await phone.model.refresh()
            #expect(phone.model.session?.userId == "b" && isClean(phone.model.watchLink))
            #expect(phone.model.watch?.deviceId == "w1")
            #expect(!link.credentialArrives())
            // The old token is only in memory, so a restart ends the tries.
            if !restarts { try await eventually("revoke of the handoff") { server.accounts["a"]?.sessions.isEmpty == true } }
            #expect(server.requests.dropFirst(sent).filter { $0.key.hasPrefix(Self.revokePath) }.allSatisfy { $0.token == old })
            #expect(server.accounts["b"]?.sessions.count == 1)
            await phone.relaunch()
            #expect(isClean(phone.model.watchLink))
        }
    }

    /// The runner pairs with a code while the server did not name the account yet.
    @Test func aPairingBeforeTheAccountIsKnownEndsTheDeclineAndKeepsTheRevokes() async throws {
        try await withPhone { phone, server in
            _ = try await leaveWaitingRevoke(phone, server)
            server.failures["GET /auth/session"] = .status(500)
            #expect(await phone.model.connect(server: server.baseURL.absoluteString, token: "code-a"))
            answerPairing(server)
            #expect(await phone.model.claimWatch(code: "K7QMW2") == nil)
            server.failures["GET /auth/session"] = nil
            await phone.model.refresh()
            #expect(phone.model.session?.userId == "a" && phone.model.watch?.deviceId == "w9")
            #expect(phone.model.watchLink.unrevokedIds == ["w1"] && !phone.model.watchLink.autoPairDeclined)
        }
    }

    @Test func anAnswerBeforeTheAccountIsKnownCountsLater() async throws {
        try await withPhone { phone, server in
            _ = try await leaveWaitingRevoke(phone, server, handoff: true)
            let link = Link(phone)
            server.failures["GET /auth/session"] = .status(500)
            #expect(await phone.model.connect(server: server.baseURL.absoluteString, token: "code-a"))
            _ = link.pair.phone.drain()
            try link.answer(.accepted)
            try await Task.sleep(for: .milliseconds(50))
            #expect(phone.model.watch == nil)
            server.failures["GET /auth/session"] = nil
            await phone.model.refresh()
            try await eventually("pairing") { phone.model.watch?.deviceId == "w2" }
            #expect(phone.model.watchLink.pendingHandoff == nil && phone.model.watchLink.unrevokedIds == ["w1"])
        }
    }

    @Test func aSignOutRevokesTheSessionOfTheHandoff() async throws {
        try await withPhone { phone, server in
            _ = try await leaveWaitingRevoke(phone, server, handoff: true)
            let link = Link(phone)
            try link.queueCredential(server: server)
            server.failures = [:]
            phone.model.signOut()
            #expect(isClean(phone.model.watchLink))
            #expect(!link.credentialArrives())
            try await eventually("revokes") { server.accounts["a"]?.sessions.isEmpty == true }
        }
    }
}
