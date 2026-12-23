import Foundation
import LeveretCore
import LeveretDevice
import Testing
@testable import Leveret

/// The pairing code, and the pairing that follows the sessions of the server.
@MainActor
@Suite struct WatchSessionTests {
    private static func session(_ id: String, _ scope: SessionScope, createdAt: Int64 = 1, expiresAt: Int64? = nil) -> AccountSession {
        AccountSession(
            id: id, label: "Label \(id)", scope: scope, createdAt: createdAt, lastSeenAt: 1, expiresAt: expiresAt, current: id == "phone"
        )
    }

    private static let day: Int64 = 86_400_000
    /// The time of a test phone in milliseconds since 1970.
    private static let nowMs = Int64(Sample.now.timeIntervalSince1970 * 1000)

    private static func status(ownerId: String?, needsCredential: Bool) -> WatchLinkStatus {
        WatchLinkStatus(
            ownerId: ownerId, needsCredential: needsCredential, heldRunIds: [], heldGeneratedAtMs: nil, pendingUploads: 0,
            appliedSettingsSeq: nil, deviceLabel: "Apple Watch", generatedAtMs: nowMs
        )
    }

    /// What the phone does now about a watch that reports `status` over an active link.
    private static func decision(_ model: LeveretPhoneModel, _ status: WatchLinkStatus) -> WatchPairingDecision {
        model.setWatchLinkState(WatchLinkState(isActivated: true, hasCounterpart: true, isReachable: true))
        model.setWatchStatus(status)
        return WatchPairingPlan.decide(model.watchPairingFacts)
    }

    @Test(arguments: [("k7qmw2", "K7QMW2"), (" K7Q MW2 ", "K7QMW2"), ("K7Q-MW2X9", "K7QMW2"), ("K7", "K7"), ("0O1IL", "")])
    func aCodeTakesTheCharactersOfTheServer(typed: String, code: String) {
        #expect(WatchCode.typed(typed) == code)
        #expect(WatchCode.isComplete(code) == (code.count == 6))
    }

    @Test func aCodeWithLettersReachesTheServer() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            server.storedAnswers["POST /auth/watch/claim"] = Data(#"{"ok":true,"deviceId":"w1","deviceLabel":"Watch","expiresAt":1900000000000}"#.utf8)
            #expect(await phone.model.claimWatch(code: "k7q mw2") == nil)
            #expect(phone.model.watch?.deviceId == "w1")
            let body = try #require(server.requests.last { $0.key == "POST /auth/watch/claim" }?.body)
            #expect(try JSONDecoder().decode([String: String].self, from: body) == ["code": "K7QMW2"])
        }
    }

    @Test func aPairingOnTheWebShowsOnThePhone() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            #expect(model.watch == nil)
            server.accounts["a"]?.sessions = [Self.session("phone", .full), Self.session("w1", .watch), Self.session("w2", .watch, createdAt: 2)]
            await model.refresh()
            #expect(model.watch == WatchLink(deviceId: "w2", deviceLabel: "Label w2", expiresAt: nil))

            // The phone forgets a watch that the web unpaired, and does not pair it again by itself.
            server.accounts["a"]?.sessions = [Self.session("phone", .full)]
            await model.refresh()
            #expect(model.watch == nil && model.watchLink.autoPairDeclined)
        }
    }

    @Test func aWatchThatWasPairedOnTheWebGetsARenewal() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.session("w1", .watch, expiresAt: Self.nowMs + 30 * Self.day)]
            await phone.signIn(as: "a")
            let paired = Self.status(ownerId: model.session?.userId, needsCredential: false)
            #expect(model.watch == WatchLink(deviceId: "w1", deviceLabel: "Label w1", expiresAt: Self.nowMs + 30 * Self.day))
            #expect(Self.decision(model, paired) == .none)
            phone.clock.advance(24 * 86_400)
            #expect(Self.decision(model, paired) == .renew)

            // The server extended the session, so the pairing needs no renewal.
            server.accounts["a"]?.sessions = [Self.session("w1", .watch, expiresAt: Self.nowMs + 54 * Self.day)]
            await model.refresh()
            #expect(model.watch?.expiresAt == Self.nowMs + 54 * Self.day)
            #expect(Self.decision(model, paired) == .none)
        }
    }

    @Test func anExpiredSessionIsNoUnpairing() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.session("w1", .watch, expiresAt: Self.nowMs + 30 * Self.day)]
            await phone.signIn(as: "a")
            phone.clock.advance(31 * 86_400)
            // Only an answer of the server tells that the session ended.
            #expect(Self.decision(model, Self.status(ownerId: nil, needsCredential: true)) == .none)
            server.accounts["a"]?.sessions = []
            await model.refresh()
            #expect(model.watch == nil && !model.watchLink.autoPairDeclined)
            #expect(Self.decision(model, Self.status(ownerId: nil, needsCredential: true)) == .pair)
        }
    }

    @Test func aSessionThatIsGoneBeforeItsEndIsAnUnpairing() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.session("w1", .watch, expiresAt: Self.nowMs + 30 * Self.day)]
            await phone.signIn(as: "a")
            phone.clock.advance(86_400)
            server.accounts["a"]?.sessions = []
            await model.refresh()
            #expect(model.watch == nil && model.watchLink.autoPairDeclined)
            #expect(Self.decision(model, Self.status(ownerId: nil, needsCredential: true)) == .none)
        }
    }

    @Test func aRevokedWatchStaysUnpairedNextToAnotherWatch() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.session("w1", .watch, expiresAt: Self.nowMs + 30 * Self.day)]
            await phone.signIn(as: "a")
            server.accounts["a"]?.sessions = [Self.session("w2", .watch, createdAt: 2, expiresAt: Self.nowMs + 10 * Self.day)]
            await model.refresh()
            #expect(model.watch?.deviceId == "w2" && model.watchLink.autoPairDeclined)
            phone.clock.advance(11 * 86_400)
            server.accounts["a"]?.sessions = []
            await model.refresh()
            #expect(model.watch == nil)
            #expect(Self.decision(model, Self.status(ownerId: nil, needsCredential: true)) == .none)
        }
    }

    @Test(arguments: [false, true])
    func aNewPairingAllowsTheRenewalsAgain(withCode: Bool) async throws {
        try await withPhone { phone, server in
            let model = phone.model
            let end = Self.nowMs + 30 * Self.day
            server.accounts["a"]?.sessions = [Self.session("w1", .watch, expiresAt: end)]
            await phone.signIn(as: "a")
            await model.loadAccount()
            server.storedAnswers["DELETE /account/sessions/"] = Data(#"{"version":1,"revokedSessionId":"w1"}"#.utf8)
            #expect(await model.revokeSession(id: "w1"))
            #expect(model.watch == nil && model.watchLink.autoPairDeclined)

            phone.clock.advance(60)
            if withCode {
                server.storedAnswers["POST /auth/watch/claim"] = Data(#"{"ok":true,"deviceId":"w2","deviceLabel":"Watch","expiresAt":\#(end)}"#.utf8)
                #expect(await model.claimWatch(code: "K7QMW2") == nil)
            } else {
                // A watch that was paired before the revoke is no answer to it.
                server.accounts["a"]?.sessions = [Self.session("w0", .watch, createdAt: Self.nowMs - Self.day, expiresAt: end)]
                await model.refresh()
                #expect(model.watch?.deviceId == "w0" && model.watchLink.autoPairDeclined)
                #expect(await model.revokeSession(id: "w0"))
                server.accounts["a"]?.sessions = [Self.session("w2", .watch, createdAt: Self.nowMs + 90_000, expiresAt: end)]
                await model.refresh()
            }
            #expect(model.watch?.deviceId == "w2" && !model.watchLink.autoPairDeclined)
        }
    }

    @Test func aRenewalReplacesOnlyTheSessionOfTheOnlyWatch() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.session("w1", .watch)]
            await phone.signIn(as: "a")
            #expect(model.replaceableWatchId == "w1")
            // The phone cannot tell which of the two sessions its own watch has.
            server.accounts["a"]?.sessions = [Self.session("w1", .watch), Self.session("w2", .watch, createdAt: 2)]
            await model.refresh()
            #expect(model.watch?.deviceId == "w1" && model.replaceableWatchId == nil)
        }
    }

    @Test func aFailedReadKeepsThePairing() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.sessions = [Self.session("w1", .watch)]
            await phone.signIn(as: "a")
            #expect(model.watch?.deviceId == "w1")
            server.failures["GET /account/sessions"] = .status(500)
            await model.refresh()
            #expect(model.watch?.deviceId == "w1")
        }
    }
}
