import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct PlanWriteTests {
    @Test func aConflictShowsTheRunOfTheOtherDevice() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            server.accounts["a"]?.scheduled[0].date = "2026-12-24"
            server.accounts["a"]?.scheduled[0].revision = 2

            #expect(await model.setSkipped(true, run) == false)
            #expect(model.planBanner == .conflict)
            #expect(model.scheduledRun(id: "alpha-wed")?.date == "2026-12-24")
            #expect(model.scheduledRun(id: "alpha-wed")?.status == .planned)
        }
    }

    @Test func aRetrySendsEachFailedWrite() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let first = try #require(model.scheduledRun(id: "alpha-wed"))
            let second = try #require(model.scheduledRun(id: "alpha-fri"))
            server.failures["PUT /scheduled-runs/"] = .status(503)
            #expect(await model.setSkipped(true, first) == false)
            #expect(await model.setSkipped(true, second) == false)
            #expect(model.planBanner == .notSaved)
            // The phone shows the values of the server until the server stores the writes.
            #expect(model.schedule?.runs.allSatisfy { $0.status == .planned } == true)

            server.failures = [:]
            model.retryPlanWrites()
            try await eventually("two skipped runs") { model.schedule?.runs.map(\.status) == [.skipped, .skipped] }
            #expect(model.planBanner == nil)
            #expect(server.accounts["a"]?.scheduled.map(\.status) == [.skipped, .skipped])
        }
    }

    @Test func aSecondAddAfterALostAnswerGivesOneRun() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let pick = PlanPick(sheet: UUID(), date: "2026-12-26", source: Sample.long)
            server.failures["PUT /scheduled-runs/"] = .answerLost
            #expect(await model.plan(pick) == false)
            #expect(model.finishedPlanSheet == nil)
            server.failures = [:]
            #expect(await model.plan(pick))
            #expect(model.finishedPlanSheet == pick.sheet)
            #expect(model.planBanner == nil)
            #expect(server.accounts["a"]?.scheduled.filter { $0.date == "2026-12-26" }.count == 1)
            #expect(model.schedule?.runs.filter { $0.date == "2026-12-26" }.count == 1)
        }
    }

    @Test func aFailedSwapMovesNoRunAndARetryMovesBoth() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            let days = { model.schedule?.runs.reduce(into: [String: String]()) { $0[$1.id] = $1.date } }
            let before = days()
            let sheet = UUID()
            server.failures["POST /scheduled-runs/batch"] = .status(500)
            #expect(await model.move(run, to: "2026-12-25", closing: sheet) == false)
            #expect(days() == before)
            #expect(model.finishedPlanSheet == nil && model.planBanner == .notSaved)

            server.failures = [:]
            model.retryPlanWrites()
            try await eventually("closed sheet") { model.finishedPlanSheet == sheet }
            #expect(days() == ["alpha-wed": "2026-12-25", "alpha-fri": "2026-12-23"])
            // The two moves go in one request, so the server never has half of a swap.
            #expect(server.count("PUT /scheduled-runs/") == 0)
        }
    }

    @Test func aRetryWithoutAConnectionKeepsTheWrite() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.failures["PUT /scheduled-runs/"] = .status(500)
            await model.setSkipped(true, try #require(model.scheduledRun(id: "alpha-wed")))
            server.failures = [:]
            let sent = server.count("PUT /scheduled-runs/")

            phone.network.update(connected: false, expensive: false)
            #expect(!model.canEditPlan)
            model.retryPlanWrites()
            try await Task.sleep(for: .milliseconds(50))
            #expect(model.planBanner == .notSaved)
            #expect(server.count("PUT /scheduled-runs/") == sent)

            phone.network.update(connected: true, expensive: false)
            model.retryPlanWrites()
            try await eventually("stored skip") { server.accounts["a"]?.scheduled.first?.status == .skipped }
        }
    }

    @Test func aDeletedRouteLeavesItsScheduledRuns() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            #expect(model.scheduledRun(id: "alpha-wed")?.routeId == "alpha-route")
            #expect(await model.deleteRoute(id: "alpha-route"))
            #expect(model.routes.isEmpty)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(run.routeId == nil && run.revision == 2)
            // The phone knows the new revision, so its next write is no conflict.
            #expect(await model.setSkipped(true, run))
        }
    }

    @Test func aRunThatAnotherDeviceDeletedLeavesThePlan() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            server.accounts["a"]?.scheduled.removeFirst()
            server.accounts["a"]?.deletedScheduled = ["alpha-wed"]
            #expect(await model.setSkipped(true, run) == false)
            #expect(model.scheduledRun(id: "alpha-wed") == nil)
            #expect(model.lostRunIds.contains("alpha-wed"))
            #expect(!model.canEdit(run))
            #expect(server.accounts["a"]?.scheduled.map(\.id) == ["alpha-fri"])
        }
    }
}
