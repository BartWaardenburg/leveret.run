import Foundation
import LeveretDevice
import Testing
@testable import Leveret

/// The passkey check before a sensitive action: the export, an archive and the schedule of a deletion.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct PasskeyCheckTests {
    /// A sensitive action of the account page.
    enum Action: CaseIterable, Sendable {
        case export, archive, deletion

        var key: String {
            switch self {
            case .export: "GET /account/export"
            case .archive: "GET /account/export/files"
            case .deletion: "POST /account/deletion"
            }
        }
    }

    nonisolated private static let optionsKey = "POST /auth/passkey/check/options"
    nonisolated private static let verifyKey = "POST /auth/passkey/check/verify"
    private static let archive = DownloadItem.archive(ExportArchive(index: 0, runCount: 1, bytes: 400))
    /// An archive with a mark, so a test can find the file on the disk.
    private static let zip = Data("ZIPMARK".utf8) + Data(repeating: 7, count: 371) + Data([0x50, 0x4B, 0x05, 0x06]) + Data(repeating: 0, count: 18)

    /// A phone on the account page, and a server that needs a check of each new session.
    private func onAccountPage(_ body: @MainActor (TestPhone, FakeServer, UUID) async throws -> Void) async throws {
        try await withPhone { phone, server async throws in
            server.needsPasskeyChecks = true
            server.storedAnswers[Action.archive.key] = Self.zip
            await phone.signIn(as: "a")
            let page = UUID()
            phone.model.passkeyCheck.pageOpened(page)
            try await body(phone, server, page)
        }
    }

    /// Runs the action to its end. Returns `true` when it did its work.
    private func run(_ action: Action, _ model: LeveretPhoneModel, _ page: UUID) async throws -> Bool {
        switch action {
        case .export: return await model.exportAccount(on: page) != nil
        case .deletion: return await model.scheduleDeletion(on: page)
        case .archive:
            model.startDownload(Self.archive, on: page)
            try await eventually("the end of the download") { !model.isDownloading }
            if case .ready = model.downloadState(Self.archive) { return true }
            return false
        }
    }

    /// The error that the runner sees after the action.
    private func shownError(_ action: Action, _ model: LeveretPhoneModel) -> String? {
        guard action == .archive else { return model.errorMessage }
        if case let .failed(reason) = model.downloadState(Self.archive) { return reason }
        return nil
    }

    private func expectNoChange(_ action: Action, _ phone: TestPhone, _ server: FakeServer, sent: Int = 1) {
        #expect(server.count(action.key) == sent)
        #expect(server.accounts["a"]?.deletionDate == nil)
        #expect(phone.model.deletion?.scheduledFor == nil)
        #expect(phone.files(containing: "ZIPMARK").isEmpty)
        #expect(phone.files(containing: "secret").isEmpty)
    }

    // MARK: The good path

    @Test(arguments: Action.allCases)
    func theActionGoesOnAfterThePasskey(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            #expect(try await run(action, phone.model, page))
            #expect(server.count(action.key) == 2)
            #expect(shownError(action, phone.model) == nil)
            #expect(phone.passkeys.checks == [TestPasskeys.Request(
                challenge: Data([0, 0, 0]), relyingParty: "leveret.run", allowedCredentials: [Data([1])], userVerification: "required", immediateOnly: true
            )])
            let token = try #require(phone.storedSession?.token)
            #expect(server.requests.filter { $0.path.hasPrefix("/auth/passkey/check") }.map(\.token) == [token, token])
            let verify = try #require(server.requests.last { $0.key == Self.verifyKey })
            let body = try #require(try JSONSerialization.jsonObject(with: verify.body) as? [String: Any])
            #expect(Set(body.keys) == ["challengeId", "response"] && body["challengeId"] as? String == "check-1")

            // The check of the session is still good, so the next action asks for nothing.
            #expect(try await run(.export, phone.model, page))
            #expect(phone.passkeys.checks.count == 1)
        }
    }

    @Test func theArchiveIsWholeAfterTheCheck() async throws {
        try await onAccountPage { phone, _, page async throws in
            #expect(try await run(.archive, phone.model, page))
            guard case let .ready(url) = phone.model.downloadState(Self.archive) else { return }
            #expect(try Data(contentsOf: url) == Self.zip)
            #expect(phone.files(containing: "PasskeyCheckRequired").isEmpty)
        }
    }

    /// A session of a pasted code also gets the check in its own name.
    @Test func aManualSessionAsksForThePasskey() async throws {
        try await withPhone { phone, server async throws in
            server.needsPasskeyChecks = true
            #expect(await phone.model.connect(server: server.baseURL.absoluteString, token: "code-a"))
            let page = UUID()
            phone.model.passkeyCheck.pageOpened(page)
            #expect(try await run(.export, phone.model, page))
            #expect(server.checkedTokens == ["code-a"])
        }
    }

    // MARK: The check gives no passkey

    @Test(arguments: Action.allCases)
    func aCancelChangesNothing(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            phone.passkeys.answers = [.failure(.cancelled)]
            #expect(try await !run(action, phone.model, page))
            expectNoChange(action, phone, server)
            #expect(server.count(Self.verifyKey) == 0)
            #expect(phone.model.errorMessage == nil)
            #expect(phone.model.downloadState(Self.archive) == nil)
            #expect(!phone.model.syncLog.contains { $0.kind == .failed })
            #expect(!phone.model.passkeyCheck.offersOtherDevice)

            // The next tap asks again.
            #expect(try await run(action, phone.model, page))
        }
    }

    @Test(arguments: Action.allCases, [
        (400, "The passkey was not accepted."),
        (429, "Too many passkey checks. Try again later, or sign out and sign in again."),
        (401, "Session expired"),
        (500, "Server error 500"),
    ])
    func aFailedCheckShowsItsReason(action: Action, failure: (status: Int, text: String)) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.failures[Self.verifyKey] = .status(failure.status)
            #expect(try await !run(action, phone.model, page))
            expectNoChange(action, phone, server)
            #expect(shownError(action, phone.model) == failure.text)
            #expect(phone.model.signInRequired == (failure.status == 401))
        }
    }

    /// The sign-in uses the text of the passkey check for a passkey that the server refuses.
    @Test func aRefusedSignInShowsTheTextOfTheCheck() async throws {
        try await withPhone { phone, server async throws in
            server.failures["POST /auth/passkey/login/verify"] = .status(401)
            let outcome = await phone.model.signInWithPasskey(immediateOnly: false)
            #expect(outcome == .failed("The passkey was not accepted."))
        }
    }

    @Test(arguments: [(429, "Too many passkey checks. Try again later, or sign out and sign in again."), (401, "Session expired"), (404, "Server error 404")])
    func aRefusedChallengeShowsNoSheet(status: Int, text: String) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.failures[Self.optionsKey] = .status(status)
            #expect(try await !run(.export, phone.model, page))
            expectNoChange(.export, phone, server)
            #expect(phone.model.errorMessage == text)
            #expect(phone.passkeys.checks.isEmpty)
        }
    }

    /// The server can ask again after a good check. The phone does not start a circle.
    @Test(arguments: Action.allCases)
    func theActionGoesOutTwoTimesAtMost(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.failures[action.key] = .answer(403, FakeServer.checkRequired)
            #expect(try await !run(action, phone.model, page))
            expectNoChange(action, phone, server, sent: 2)
            #expect(shownError(action, phone.model) == "Passkey check needed")
            #expect(phone.passkeys.checks.count == 1)
        }
    }

    // MARK: No passkey on this iPhone

    @Test(arguments: Action.allCases)
    func aPasskeyOfAnotherDeviceAnswers(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            phone.passkeys.answers = [.failure(.notOnThisDevice)]
            let model = phone.model
            let end = Task { try await run(action, model, page) }
            try await eventually("the offer of another device") { model.passkeyCheck.offersOtherDevice }
            model.passkeyCheck.answerOtherDevice(true)
            #expect(try await end.value)
            #expect(phone.passkeys.checks.map(\.immediateOnly) == [true, false])
            #expect(phone.passkeys.checks.last?.allowedCredentials == [Data([1])])
            #expect(server.count(Self.optionsKey) == 1 && !model.passkeyCheck.offersOtherDevice)
        }
    }

    @Test func aDeclinedOfferChangesNothing() async throws {
        try await onAccountPage { phone, server, page async throws in
            phone.passkeys.answers = [.failure(.notOnThisDevice)]
            let model = phone.model
            let end = Task { try await run(.deletion, model, page) }
            try await eventually("the offer of another device") { model.passkeyCheck.offersOtherDevice }
            model.passkeyCheck.answerOtherDevice(false)
            #expect(try await !end.value)
            expectNoChange(.deletion, phone, server)
            #expect(model.errorMessage == nil && phone.passkeys.checks.count == 1)
        }
    }

    @Test(arguments: [
        (#"{"challenge":"AAAA","rpId":"leveret.run","allowCredentials":[]}"#, "This account has no passkey."),
        (#"{"challenge":"AAAA","rpId":"leveret.run"}"#, "This account has no passkey."),
        (#"{"challenge":"AAAA","rpId":"localhost","allowCredentials":[{"id":"AQ"}]}"#, "This server does not support passkeys on iPhone. Use the web."),
        (#"{"challenge":"","rpId":"leveret.run"}"#, "The server sent sign-in options that Leveret cannot read."),
    ])
    func optionsWithoutAUsablePasskeyShowNoSheet(options: String, text: String) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.checkOptions = options
            #expect(try await !run(.export, phone.model, page))
            expectNoChange(.export, phone, server)
            #expect(phone.model.errorMessage == text)
            #expect(phone.passkeys.checks.isEmpty)
        }
    }

    @Test func aBuildWithoutPasskeysNamesTheWeb() async throws {
        try await onAccountPage { phone, server, page async throws in
            phone.passkeys.answers = [.failure(.notAvailable("No entitlement"))]
            #expect(try await !run(.export, phone.model, page))
            expectNoChange(.export, phone, server)
            #expect(phone.model.errorMessage == "Passkeys are not available in this build. Use the web.")
        }
    }

    // MARK: The runner or the session leaves

    /// Leaves in one way while the sheet of the check is open.
    enum Exit: CaseIterable, Sendable { case page, signOut, otherAccount, sameAccount }

    @Test(arguments: Action.allCases, Exit.allCases)
    func anActionEndsWhenTheRunnerLeavesTheSheet(action: Action, exit: Exit) async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            phone.passkeys.staysOpen = true
            let end = Task { try await run(action, model, page) }
            try await eventually("the sheet") { phone.passkeys.checks.count == 1 && phone.passkeys.openSheets == 1 }
            switch exit {
            case .page: model.passkeyCheck.pageClosed(page)
            case .signOut: model.signOut()
            case .otherAccount, .sameAccount:
                // The other sign-in is a pasted code, because the system shows one sheet.
                #expect(await model.connect(server: server.baseURL.absoluteString, token: exit == .sameAccount ? "code-a" : "code-b"))
            }
            #expect(try await !end.value)
            try await eventually("a closed sheet") { phone.passkeys.openSheets == 0 }
            expectNoChange(action, phone, server)
            #expect(server.count(Self.verifyKey) == 0 && server.checkedTokens.isEmpty)
            #expect(model.errorMessage == nil && !model.isDownloading && !model.isExporting && !model.isSchedulingDeletion)
            #expect(server.accounts["b"]?.deletionDate == nil)
        }
    }

    /// The runner leaves while a request is on its way: the first request, the challenge or the answer of the passkey.
    @Test(arguments: [Action.export.key, optionsKey, verifyKey], [true, false])
    func anActionEndsWhenTheRunnerLeavesDuringARequest(held: String, signsOut: Bool) async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            server.hold(held)
            let end = Task { try await run(.export, model, page) }
            try await server.holding(held)
            if signsOut { model.signOut() } else { model.passkeyCheck.pageClosed(page) }
            // A return to the page does not bring the action back.
            model.passkeyCheck.pageOpened(page)
            server.release(held)
            #expect(try await !end.value)
            expectNoChange(.export, phone, server)
            #expect(phone.passkeys.checks.count == (held == Self.verifyKey ? 1 : 0))
            #expect(model.errorMessage == nil)
        }
    }

    @Test func aLeftOfferEndsTheAction() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            phone.passkeys.answers = [.failure(.notOnThisDevice)]
            let end = Task { try await run(.export, model, page) }
            try await eventually("the offer of another device") { model.passkeyCheck.offersOtherDevice }
            model.passkeyCheck.pageClosed(page)
            #expect(try await !end.value)
            #expect(!model.passkeyCheck.offersOtherDevice)
            expectNoChange(.export, phone, server)
        }
    }

    /// The sheet of the deletion closes over the account page, and the page under it stays open.
    @Test func aClosedSheetEndsOnlyItsOwnActions() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            let sheet = UUID()
            model.passkeyCheck.pageOpened(sheet)
            phone.passkeys.staysOpen = true
            let deletion = Task { try await run(.deletion, model, sheet) }
            let export = Task { try await run(.export, model, page) }
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 && server.count(Action.export.key) == 1 && server.count(Action.deletion.key) == 1 }
            model.passkeyCheck.pageClosed(sheet)
            phone.passkeys.close()
            #expect(try await !deletion.value)
            #expect(try await export.value)
            #expect(server.accounts["a"]?.deletionDate == nil && server.count(Action.deletion.key) == 1)
        }
    }

    @Test func aCancelledDownloadClosesItsSheet() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            phone.passkeys.staysOpen = true
            model.startDownload(Self.archive, on: page)
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 }
            model.cancelDownload(Self.archive)
            try await eventually("a closed sheet") { phone.passkeys.openSheets == 0 }
            expectNoChange(.archive, phone, server)
            #expect(model.downloadState(Self.archive) == nil)
            phone.passkeys.close()
            #expect(try await run(.archive, model, page))
        }
    }

    // MARK: Two taps

    @Test(arguments: Action.allCases)
    func aSecondTapStartsNoSecondAction(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            phone.passkeys.staysOpen = true
            let first = Task { try await run(action, model, page) }
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 }
            switch action {
            case .export: #expect(await model.exportAccount(on: page) == nil)
            case .deletion: #expect(await !model.scheduleDeletion(on: page))
            case .archive: model.startDownload(Self.archive, on: page)
            }
            #expect(server.count(action.key) == 1)
            phone.passkeys.close()
            #expect(try await first.value)
            #expect(server.count(action.key) == 2 && phone.passkeys.checks.count == 1)
        }
    }

    @Test func twoActionsShareOneSheet() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            phone.passkeys.staysOpen = true
            let export = Task { try await run(.export, model, page) }
            let archive = Task { try await run(.archive, model, page) }
            try await eventually("both requests") { server.count(Action.export.key) == 1 && server.count(Action.archive.key) == 1 && phone.passkeys.openSheets == 1 }
            phone.passkeys.close()
            #expect(try await export.value)
            #expect(try await archive.value)
            #expect(phone.passkeys.checks.count == 1 && server.count(Self.verifyKey) == 1)
        }
    }

    // MARK: Other errors and an older server

    @Test(arguments: Action.allCases, [
        #"{"_tag":"@leveret/contract/ForbiddenError","message":"A full session is required."}"#,
        #"{"message":"@leveret/contract/PasskeyCheckRequired"}"#,
        #"{"_tag":["@leveret/contract/PasskeyCheckRequired"]}"#,
        #"["@leveret/contract/PasskeyCheckRequired"]"#,
        #"<html>"_tag":"@leveret/contract/PasskeyCheckRequired"</html>"#,
        "",
    ])
    func anotherRefusalAsksForNoPasskey(action: Action, body: String) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.failures[action.key] = .answer(403, body)
            #expect(try await !run(action, phone.model, page))
            expectNoChange(action, phone, server)
            #expect(shownError(action, phone.model) == "Session expired")
            #expect(server.count(Self.optionsKey) == 0)
        }
    }

    @Test(arguments: [(401, "Session expired"), (500, "Server error 500")])
    func onlyTheStatus403AsksForThePasskey(status: Int, text: String) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.failures[Action.export.key] = .answer(status, FakeServer.checkRequired)
            #expect(try await !run(.export, phone.model, page))
            #expect(phone.model.errorMessage == text && server.count(Self.optionsKey) == 0)
        }
    }

    @Test(arguments: Action.allCases)
    func anOlderServerNeedsNoCheck(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            server.needsPasskeyChecks = false
            server.failures["POST /auth/passkey/check/"] = .status(404)
            #expect(try await run(action, phone.model, page))
            #expect(server.count(action.key) == 1 && phone.passkeys.checks.isEmpty)
            #expect(!server.requests.contains { $0.path.hasPrefix("/auth/passkey/check") })
        }
    }

    // MARK: Files

    /// The system breaks the connection of an app in the background.
    @Test func aBrokenDownloadAfterTheCheckLeavesNoFile() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            phone.passkeys.staysOpen = true
            model.startDownload(Self.archive, on: page)
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 }
            // The bytes of the refusal are no progress of the archive.
            try await Task.sleep(for: .milliseconds(300))
            #expect(model.downloadState(Self.archive) == .running(received: 0, expected: 400))
            (server.splits, server.breaks) = ([Action.archive.key], [Action.archive.key])
            phone.passkeys.close()
            try await server.holding(Action.archive.key)
            server.release(Action.archive.key)
            try await eventually("the end of the download") { !model.isDownloading }
            #expect(shownError(.archive, model) != nil)
            expectNoChange(.archive, phone, server, sent: 2)
            // The check of the session is still good, so the next try asks for nothing.
            (server.splits, server.breaks) = ([], [])
            #expect(try await run(.archive, model, page))
            #expect(phone.passkeys.checks.count == 1)
        }
    }

    // MARK: The order of checks and sessions

    /// The system refuses a second sheet while the first one closes.
    @Test func aNewCheckWaitsForTheEarlierSheet() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            (phone.passkeys.staysOpen, phone.passkeys.closesSlowly) = (true, true)
            let first = Task { try await run(.export, model, page) }
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 }
            model.passkeyCheck.pageClosed(page)
            model.passkeyCheck.pageOpened(page)
            #expect(try await !first.value)
            let second = Task { try await run(.deletion, model, page) }
            try await eventually("the second action") { server.count(Action.deletion.key) == 1 }
            try await Task.sleep(for: .milliseconds(100))
            #expect(phone.passkeys.checks.count == 1 && phone.passkeys.openSheets == 1)
            phone.passkeys.closesSlowly = false
            try await eventually("the second sheet") { phone.passkeys.checks.count == 2 }
            phone.passkeys.close()
            #expect(try await second.value)
        }
    }

    /// The end of a cancelled check comes after the start of a newer one, which the next action still shares.
    @Test func aCancelledCheckDoesNotClearANewerOne() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            (phone.passkeys.staysOpen, phone.passkeys.closesSlowly) = (true, true)
            let first = Task { try await run(.export, model, page) }
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 }
            model.passkeyCheck.pageClosed(page)
            model.passkeyCheck.pageOpened(page)
            #expect(try await !first.value)
            let second = Task { try await run(.deletion, model, page) }
            try await eventually("the second action") { server.count(Action.deletion.key) == 1 }
            phone.passkeys.closesSlowly = false
            try await eventually("the second sheet") { phone.passkeys.checks.count == 2 }
            let third = Task { try await run(.archive, model, page) }
            try await eventually("the third action") { server.count(Action.archive.key) == 1 }
            try await Task.sleep(for: .milliseconds(100))
            phone.passkeys.close()
            #expect(try await second.value)
            #expect(try await third.value)
            #expect(phone.passkeys.checks.count == 2 && server.count(Self.verifyKey) == 1)
        }
    }

    /// The answer of an earlier session arrives while the same action of the new session runs.
    @Test(arguments: [Action.export, .deletion])
    func anEarlierSessionLeavesTheActionOfTheNewOneRunning(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            let isRunning: @MainActor () -> Bool = { action == .export ? model.isExporting : model.isSchedulingDeletion }
            server.hold(action.key)
            let old = Task { try await run(action, model, page) }
            try await server.holding(action.key)
            #expect(await model.connect(server: server.baseURL.absoluteString, token: "code-b"))
            phone.passkeys.staysOpen = true
            let new = Task { try await run(action, model, page) }
            try await eventually("the sheet of the new session") { phone.passkeys.openSheets == 1 }
            server.release(action.key)
            #expect(try await !old.value)
            #expect(isRunning())
            phone.passkeys.close()
            #expect(try await new.value)
            #expect(!isRunning())
        }
    }

    @Test(arguments: Action.allCases)
    func aLateEndOfAnEarlierSessionDoesNotEndTheNewOne(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            // The server ended the session of this phone.
            (server.tokens, server.storedAnswers) = (["code-b": "b"], [:])
            server.hold(action.key)
            let old = Task { try await run(action, model, page) }
            try await server.holding(action.key)
            #expect(await model.connect(server: server.baseURL.absoluteString, token: "code-b"))
            server.release(action.key)
            #expect(try await !old.value)
            try await Task.sleep(for: .milliseconds(100))
            #expect(!model.signInRequired && model.errorMessage == nil)
        }
    }

    /// The export keeps the shared check open. The deletion of the closed sheet no longer waits for it.
    @Test func theWaitOfAnActionEndsWithThatAction() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            let sheet = UUID()
            model.passkeyCheck.pageOpened(sheet)
            phone.passkeys.staysOpen = true
            let deletion = Task { try await run(.deletion, model, sheet) }
            let export = Task { try await run(.export, model, page) }
            try await eventually("the shared sheet") {
                phone.passkeys.openSheets == 1 && server.count(Action.export.key) == 1 && server.count(Action.deletion.key) == 1
            }
            try await Task.sleep(for: .milliseconds(100))
            model.passkeyCheck.pageClosed(sheet)
            for _ in 0..<100 where model.isSchedulingDeletion { try await Task.sleep(for: .milliseconds(5)) }
            #expect(!model.isSchedulingDeletion && model.isExporting && phone.passkeys.openSheets == 1)
            phone.passkeys.close()
            #expect(try await !deletion.value)
            #expect(try await export.value)
        }
    }

    // MARK: A deletion whose answer did not arrive

    /// The server scheduled the deletion, but the phone got no answer. The state on the server decides.
    @Test func aLostAnswerOfTheDeletionReadsTheState() async throws {
        try await onAccountPage { phone, server, page async throws in
            server.needsPasskeyChecks = false
            server.failures[Action.deletion.key] = .answerLost
            #expect(try await run(.deletion, phone.model, page))
            #expect(server.accounts["a"]?.deletionDate != nil)
            #expect(phone.model.deletion?.scheduledFor != nil && phone.model.errorMessage == nil)
        }
    }

    /// The phone does not know if the server has the deletion, so it does not say that nothing changed.
    @Test func anUnknownDeletionTellsTheRunnerToRefresh() async throws {
        try await onAccountPage { phone, server, page async throws in
            server.needsPasskeyChecks = false
            server.failures = [Action.deletion.key: .answerLost, "GET /account/deletion": .status(500)]
            #expect(try await !run(.deletion, phone.model, page))
            #expect(phone.model.errorMessage == LeveretPhoneModel.deletionNotConfirmed)
        }
    }

    /// The runner taps `Cancel` when the deletion is already on its way. The account page then shows what the server did.
    @Test func aCancelAfterTheSecondRequestShowsTheState() async throws {
        try await onAccountPage { phone, server, page async throws in
            let model = phone.model
            let sheet = UUID()
            model.passkeyCheck.pageOpened(sheet)
            phone.passkeys.staysOpen = true
            let deletion = Task { try await run(.deletion, model, sheet) }
            try await eventually("the sheet") { phone.passkeys.openSheets == 1 }
            server.hold(Action.deletion.key)
            phone.passkeys.close()
            try await server.holding(Action.deletion.key)
            model.passkeyCheck.pageClosed(sheet)
            #expect(model.isSchedulingDeletion)
            server.release(Action.deletion.key)
            #expect(try await deletion.value)
            #expect(model.deletion?.scheduledFor != nil && !model.isSchedulingDeletion)
        }
    }

    /// A tap can still arrive during the closing animation.
    @Test(arguments: Action.allCases)
    func aClosedPageStartsNoAction(action: Action) async throws {
        try await onAccountPage { phone, server, page async throws in
            phone.model.passkeyCheck.pageClosed(page)
            #expect(try await !run(action, phone.model, page))
            expectNoChange(action, phone, server, sent: 0)
            #expect(phone.model.errorMessage == nil)
        }
    }
}
