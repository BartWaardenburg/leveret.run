import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct PlanGenerationTests {
    private func withRacer(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"] = Sample.racer("Alpha")
            await phone.signIn(as: "a")
            try await body(phone, server)
        }
    }

    private func preview(_ model: LeveretPhoneModel) -> GeneratedPlan? {
        if case let .ready(plan) = model.planBuild?.phase { plan } else { nil }
    }

    private func bodies(_ server: FakeServer) -> [String] {
        server.requests.filter { $0.key == "POST /plan/generate" }.map { String(decoding: $0.body, as: UTF8.self) }
    }

    @Test func aDryRunChangesNothing() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let (runs, plan) = (model.schedule, model.trainingPlan)
            await model.startPlanBuild()
            #expect(preview(model)?.added.map(\.date) == ["2026-12-26", "2026-12-28"])
            #expect(bodies(server) == ["{}"])
            #expect(server.accounts["a"]?.scheduled.count == 2 && server.accounts["a"]?.plan?.generation == nil)
            model.closePlanBuild()
            #expect(model.schedule == runs && model.trainingPlan == plan && model.planBuild == nil)
        }
    }

    @Test func anAppliedPlanReachesTheWeekAndTheWatch() async throws {
        try await withRacer { phone, _ in
            let model = phone.model
            await model.startPlanBuild()
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .applied)
            #expect(model.trainingPlan?.generation == PlanGeneration(stale: false))
            #expect(model.scheduledRun(id: "plan-2026-12-26")?.origin == .plan)
            let watch = try #require(model.watchPlan.outgoing?.runSetJSON)
            #expect(watch.range(of: Data("sr.plan-2026-12-26.1".utf8)) != nil)
            #expect(watch.range(of: Data("sr.plan-2026-12-28.1".utf8)) != nil)
        }
    }

    @Test func aWaitingEditGoesBeforeTheDryRunAndStays() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.failures["PUT /scheduled-runs/"] = .status(503)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run) == false)
            server.failures = [:]
            await model.startPlanBuild()
            #expect(server.accounts["a"]?.scheduled.first?.status == .skipped)
            #expect(preview(model) != nil && model.planBanner == nil)
            let keys = server.requests.map(\.key)
            let lastEdit = try #require(keys.lastIndex(of: "PUT /scheduled-runs/alpha-wed"))
            let dryRun = try #require(keys.firstIndex(of: "POST /plan/generate"))
            #expect(lastEdit < dryRun)
            await model.applyPlanBuild()
            #expect(model.scheduledRun(id: "alpha-wed")?.status == .skipped)
        }
    }

    @Test func aWriteOnItsWayEndsBeforeTheDryRun() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            server.hold("PUT /scheduled-runs/")
            let write = Task { await model.setSkipped(true, run) }
            try await server.holding("PUT /scheduled-runs/")
            let build = Task { await model.startPlanBuild() }
            try await Task.sleep(for: .milliseconds(50))
            #expect(server.count("POST /plan/generate") == 0)
            server.release("PUT /scheduled-runs/")
            #expect(await write.value)
            await build.value
            #expect(preview(model) != nil)
        }
    }

    @Test func anEditThatTheServerDoesNotTakeStopsTheBuild() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.failures["PUT /scheduled-runs/"] = .status(503)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run) == false)
            await model.startPlanBuild()
            #expect(model.planBuild?.phase == .editsNotSent)
            #expect(server.count("POST /plan/generate") == 0)
            #expect(model.planBanner == .notSaved)
            server.failures = [:]
            await model.startPlanBuild()
            #expect(preview(model) != nil)
        }
    }

    @Test func aChangeAfterTheDryRunGivesANewDryRun() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.accounts["a"]?.scheduled.append(Sample.planned("other", on: "2026-12-26", name: "Alpha other"))
            await model.applyPlanBuild()
            #expect(model.planBuild?.changedElsewhere == true)
            #expect(preview(model)?.added.map(\.date) == ["2026-12-28"])
            #expect(server.accounts["a"]?.plan?.generation == nil)
            // The week behind the sheet has the run of the other device.
            #expect(model.scheduledRun(id: "other") != nil)
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .applied)
        }
    }

    @Test(arguments: PlanRefusal.allCases)
    func aRefusalShowsItsReason(reason: PlanRefusal) async throws {
        try await withRacer { phone, server in
            server.accounts["a"]?.planRefusal = reason
            await phone.model.startPlanBuild()
            #expect(phone.model.planBuild?.phase == .refused(reason))
        }
    }

    @Test func aLostAnswerToAnApplyLosesNoRun() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.failures["POST /plan/generate"] = .answerLost
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .failed)
            server.failures = [:]
            await model.startPlanBuild()
            #expect(preview(model)?.changesNoRun == true)
            #expect(model.trainingPlan?.generation != nil && model.scheduledRun(id: "plan-2026-12-26") != nil)
            #expect(server.accounts["a"]?.scheduled.count == 4)
        }
    }

    @Test func aClosedSheetAfterALostAnswerReadsThePlan() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.failures["POST /plan/generate"] = .answerLost
            await model.applyPlanBuild()
            model.closePlanBuild()
            try await eventually("the runs of the plan") { model.scheduledRun(id: "plan-2026-12-26") != nil }
        }
    }

    @Test(arguments: [false, true])
    func anAnswerAfterASignOutChangesNothing(applies: Bool) async throws {
        try await withRacer { phone, server in
            let model = phone.model
            if applies { await model.startPlanBuild() }
            server.hold("POST /plan/generate")
            let task = Task { applies ? await model.applyPlanBuild() : await model.startPlanBuild() }
            try await server.holding("POST /plan/generate")
            model.signOut()
            #expect(model.planBuild == nil)
            let (runs, plan) = (model.schedule, model.trainingPlan)
            server.release("POST /plan/generate")
            await task.value
            #expect(model.planBuild == nil && model.schedule == runs && model.trainingPlan == plan)
            #expect(phone.files(containing: "Alpha").isEmpty)
        }
    }

    @Test func aDryRunOfAClosedSheetDoesNotReturn() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.hold("POST /plan/generate")
            let task = Task { await model.startPlanBuild() }
            try await server.holding("POST /plan/generate")
            model.closePlanBuild()
            server.release("POST /plan/generate")
            await task.value
            #expect(model.planBuild == nil)
        }
    }

    @Test func aLateDryRunDoesNotReplaceANewerOne() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.hold("POST /plan/generate")
            let first = Task { await model.startPlanBuild() }
            try await server.holding("POST /plan/generate")
            model.closePlanBuild()
            server.accounts["a"]?.planRefusal = .raceInPast
            await model.startPlanBuild()
            server.release("POST /plan/generate")
            await first.value
            #expect(model.planBuild?.phase == .refused(.raceInPast))
        }
    }

    @Test func anOfflinePhoneStoresNoPlan() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            phone.network.update(connected: false, expensive: false)
            #expect(!model.canReachPlan)
            await model.applyPlanBuild()
            #expect(bodies(server) == ["{}"])
        }
    }

    @Test func anEditLocksARunOfThePlanAndUnlockGivesItBack() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            await model.applyPlanBuild()
            #expect(model.scheduledRun(id: "plan-2026-12-26")?.isLocked == false)
            let run = try #require(model.scheduledRun(id: "plan-2026-12-26"))
            #expect(await model.setSkipped(true, run))
            #expect(model.scheduledRun(id: "plan-2026-12-26")?.isLocked == true)
            let locked = try #require(model.scheduledRun(id: "plan-2026-12-26"))
            #expect(await model.unlock(locked))
            #expect(model.scheduledRun(id: "plan-2026-12-26")?.isLocked == false)
            #expect(server.accounts["a"]?.scheduled.first { $0.id == "plan-2026-12-26" }?.status == .skipped)
        }
    }
}

@MainActor
@Suite struct TodaySuggestionTests {
    private let candidate = WorkoutCandidate(source: Sample.easy, workout: WorkoutTitle(name: "45 min easy", family: .easy))

    private func withCandidates(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.candidates = [candidate]
            await phone.signIn(as: "a")
            try await body(phone, server)
        }
    }

    @Test func anOpenDayGetsWorkoutsAndAddPlansOne() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            #expect(model.isTodayOpen)
            await model.loadSuggestions()
            #expect(model.suggestions == .loaded(TodaySuggestions(date: Sample.today, candidates: [candidate])))
            #expect(await model.plan(PlanPick(sheet: UUID(), date: model.today, source: candidate.source)))
            #expect(!model.isTodayOpen && model.suggestionRequest == nil)
            #expect(server.accounts["a"]?.scheduled.filter { $0.date == Sample.today }.map(\.source) == [Sample.easy])
        }
    }

    @Test func anOfflinePhoneAsksForNoWorkout() async throws {
        try await withCandidates { phone, server in
            phone.network.update(connected: false, expensive: false)
            #expect(phone.model.suggestionRequest == nil)
            await phone.model.loadSuggestions()
            #expect(server.count("POST /workouts/today") == 0)
        }
    }

    @Test func aFailedReadCanStartAgain() async throws {
        try await withCandidates { phone, server in
            server.failures["POST /workouts/today"] = .status(500)
            await phone.model.loadSuggestions()
            #expect(phone.model.suggestions == .failed)
            server.failures = [:]
            await phone.model.loadSuggestions()
            #expect(phone.model.suggestions == .loaded(TodaySuggestions(date: Sample.today, candidates: [candidate])))
        }
    }

    @Test func anAnswerAfterAChangeOfAccountChangesNothing() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            server.hold("POST /workouts/today")
            let read = Task { await model.loadSuggestions() }
            try await server.holding("POST /workouts/today")
            await phone.signIn(as: "b")
            server.release("POST /workouts/today")
            await read.value
            #expect(model.suggestions == .idle)
        }
    }
}
