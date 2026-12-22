import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct AccountTests {
    @Test func theNextAccountShowsNothingOfTheEarlierOne() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            #expect(model.runs.map(\.displayTitle) == ["Alpha loop"])
            #expect(await model.detail(for: "alpha-run") != nil)
            try await eventually("widget snapshot of the account") { phone.snapshots.load()?.upcoming.first?.name == "Alpha easy" }

            server.hold("GET /runs")
            let signIn = Task { await phone.signIn(as: "b") }
            try await server.holding("GET /runs")
            // The account is new and no answer arrived yet.
            #expect(phone.snapshots.load() == nil)
            #expect(model.runs.isEmpty && model.details.isEmpty && model.routes.isEmpty)
            #expect(model.schedule == nil && model.fitness == nil && model.syncLog.isEmpty)
            #expect(phone.files(containing: "Alpha").isEmpty)

            server.release("GET /runs")
            await signIn.value
            #expect(model.session?.userId == "b")
            #expect(model.runs.map(\.displayTitle) == ["Beta loop"])
            #expect(model.schedule?.runs.map(\.name) == ["Beta easy", "Beta long"])
            #expect(phone.files(containing: "Alpha").isEmpty)
        }
    }

    @Test func aSignOutRemovesTheAccountAtOnce() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            let token = try #require(phone.storedSession?.token)
            try await eventually("widget snapshot") { phone.snapshots.load() != nil }

            phone.model.signOut()
            #expect(phone.snapshots.load() == nil)
            #expect(phone.storedSession == nil)
            #expect(phone.model.mode == .demo && phone.model.api == nil)
            #expect(phone.files(containing: "Alpha").isEmpty)
            try await eventually("logout on the server") { server.tokens[token] == nil }

            await phone.relaunch()
            #expect(phone.model.mode == .demo)
            #expect(!phone.model.runs.contains { $0.displayTitle == "Alpha loop" })
        }
    }

    @Test func aRenewalKeepsThePlanEditsAndTheWidgetsOfTheAccount() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            try await eventually("widget snapshot") { phone.snapshots.load() != nil }
            server.failures["PUT /scheduled-runs/"] = .status(500)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run) == false)
            #expect(model.planBanner == .notSaved)

            server.hold("GET /runs")
            let renewal = Task { await phone.signIn(as: "a") }
            try await server.holding("GET /runs")
            #expect(phone.snapshots.load() != nil)
            server.release("GET /runs")
            await renewal.value

            #expect(model.planBanner == .notSaved)
            server.failures = [:]
            model.retryPlanWrites()
            try await eventually("stored skip") { server.accounts["a"]?.scheduled.first?.status == .skipped }
            try await eventually("empty banner") { model.planBanner == nil }
        }
    }

    @Test func aFailedPlanEditNeverReachesTheNextAccount() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.failures["PUT /scheduled-runs/"] = .status(500)
            await model.setSkipped(true, try #require(model.scheduledRun(id: "alpha-wed")))
            server.failures = [:]
            let sent = server.count("PUT /scheduled-runs/")

            await phone.signIn(as: "b")
            #expect(model.planBanner == nil)
            model.retryPlanWrites()
            await model.reloadSchedule()
            #expect(server.count("PUT /scheduled-runs/") == sent)
        }
    }

    @Test func aRestartWithoutAConnectionShowsTheStoredAccount() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            server.isOffline = true
            await phone.relaunch()
            #expect(phone.model.mode == .live)
            #expect(phone.model.runs.map(\.displayTitle) == ["Alpha loop"])
            #expect(phone.model.schedule?.runs.count == 2)
            #expect(phone.model.sync == .offline(Sample.now))
        }
    }

    /// The server names the account of a pasted code later, and the file system refuses the folder of that account.
    @Test func aRefusedCacheMoveKeepsTheSessionAndItsCache() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.hold("GET /auth/session")
            let connection = Task { await model.connect(server: server.baseURL.absoluteString, token: "code-a") }
            try await server.holding("GET /auth/session")
            let manager = FileManager.default
            try manager.setAttributes([.posixPermissions: 0o500], ofItemAtPath: phone.cacheFolder.path)
            defer { try? manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: phone.cacheFolder.path) }
            server.release("GET /auth/session")
            #expect(await connection.value)

            #expect(model.session?.userId == nil)
            #expect(phone.storedSession?.userId == nil)
            #expect(model.storageWarning == nil)
            #expect(model.runs.map(\.displayTitle) == ["Alpha loop"])

            // The next good refresh tries again, and a restart then reads the cache of the account.
            try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: phone.cacheFolder.path)
            await model.refresh()
            #expect(model.session?.userId == "a")
            #expect(phone.storedSession?.userId == "a")
            server.isOffline = true
            await phone.relaunch()
            #expect(phone.model.runs.map(\.displayTitle) == ["Alpha loop"])
        }
    }
}
