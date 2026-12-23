import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct LateAnswerTests {
    @Test func aReadThatEndsAfterASignOutChangesNothing() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.hold("GET /runs/alpha-run")
            let read = Task { await model.detail(for: "alpha-run") }
            try await server.holding("GET /runs/alpha-run")
            model.signOut()
            server.release("GET /runs/alpha-run")
            #expect(await read.value == nil)
            #expect(model.details["alpha-run"] == nil)
            #expect(phone.files(containing: "Alpha").isEmpty)
        }
    }

    @Test func aWriteThatEndsAfterASignOutChangesNothing() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            server.hold("PUT /scheduled-runs/")
            let write = Task { await model.setSkipped(true, run) }
            try await server.holding("PUT /scheduled-runs/")
            model.signOut()
            let demo = model.schedule
            server.release("PUT /scheduled-runs/")
            #expect(await write.value == false)
            #expect(model.schedule == demo)
            #expect(model.planBanner == nil && model.errorMessage == nil)
            #expect(phone.files(containing: "Alpha").isEmpty)
        }
    }

    @Test func aRefreshThatEndsAfterASignOutChangesNothing() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.hold("GET /routes")
            let refresh = Task { await model.refresh() }
            try await server.holding("GET /routes")
            model.signOut()
            let demoRuns = model.runs
            server.release("GET /routes")
            await refresh.value
            #expect(model.runs == demoRuns)
            #expect(!model.routes.contains { $0.name == "Alpha route" })
            #expect(phone.files(containing: "Alpha").isEmpty)
        }
    }

    @Test func aRefreshKeepsAWriteThatOvertookIt() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            // The server answers the read before the write, and the answer arrives after it.
            server.hold("GET /scheduled-runs")
            let refresh = Task { await model.refresh() }
            try await server.holding("GET /scheduled-runs")
            #expect(await model.setSkipped(true, run))
            server.isOffline = true
            server.release("GET /scheduled-runs")
            await refresh.value
            #expect(model.scheduledRun(id: "alpha-wed")?.status == .skipped)
            #expect(model.scheduledRun(id: "alpha-wed")?.revision == 2)
        }
    }

    @Test func anOlderRefreshNeverReplacesANewerOne() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.hold("GET /runs")
            let older = Task { await model.refresh() }
            try await server.holding("GET /runs")
            server.accounts["a"]?.runs[0].title = "Alpha renamed"
            server.accounts["a"]?.runs[0].changeSeq = 2
            await model.refresh()
            #expect(model.runs.first?.displayTitle == "Alpha renamed")
            server.release("GET /runs")
            await older.value
            #expect(model.runs.first?.displayTitle == "Alpha renamed")
            #expect(model.sync == .synced(Sample.now))
        }
    }

    // MARK: A change of another client during a refresh

    /// Makes the run of the account 15 minutes long on the server.
    private func trim(_ server: FakeServer) {
        guard var account = server.accounts["a"] else { return }
        account.runs[0].durationSec = 900
        account.runs[0].changeSeq += 1
        account.storeSeq = account.storeSeq.map { $0 + 1 }
        server.accounts["a"] = account
    }

    @Test(arguments: ["GET /fitness", "GET /runs", "GET /records"])
    func aRefreshNeverMixesTwoVersionsOfTheAccount(answer: String) async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            #expect(model.runs.first?.durationSec != 900)
            server.changesAfter[answer] = { self.trim(server) }
            await model.refresh()
            #expect(server.changesAfter.isEmpty)
            let run = try #require(model.runs.first)
            #expect(model.fitness?.series.first?.load == Double(run.durationSec) / 60)
            #expect(model.fitness?.changeSeq == model.records?.changeSeq)
        }
    }

    @Test func anOlderServerGivesTheLoadOfTheRunsThatThePhoneHas() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.storeSeq = nil
            await phone.signIn(as: "a")
            // Without a number, the fitness of this order is the last one that the phone can check.
            server.changesAfter["GET /fitness"] = { self.trim(server) }
            await model.refresh()
            #expect(model.runs.first?.durationSec == 900 && model.fitness?.series.first?.load == 15)
        }
    }

    @Test func aStoreThatChangesAllTheTimeEndsTheRefresh() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let fitness = model.fitness
            let reads = server.count("GET /runs")
            @MainActor func change() {
                server.accounts["a"]?.storeSeq = server.count("GET /fitness") + 10
                server.changesAfter["GET /fitness"] = change
            }
            server.changesAfter["GET /fitness"] = change
            await model.refresh()
            #expect(server.count("GET /runs") == reads + 3 && model.sync == .synced(Sample.now))
            #expect(model.fitness == fitness)
        }
    }
}
