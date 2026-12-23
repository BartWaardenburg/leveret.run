import Foundation
import LeveretCore
import Observation
import Synchronization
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

    @Test func aConflictOfAWaitingEditStopsTheBuild() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.failures["PUT /scheduled-runs/"] = .status(503)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run) == false)
            server.failures = [:]
            server.accounts["a"]?.scheduled[0].revision += 1
            await model.startPlanBuild()
            #expect(model.planBuild?.phase == .changedElsewhere)
            #expect(server.count("POST /plan/generate") == 0)
            await model.startPlanBuild()
            #expect(preview(model) != nil)
        }
    }

    @Test func anEditThatFailsWhileTheSheetIsOpenGoesBeforeTheApply() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.failures["PUT /scheduled-runs/"] = .status(503)
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run) == false)
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .editsNotSent)
            #expect(server.accounts["a"]?.plan?.generation == nil)
            server.failures = [:]
            await model.startPlanBuild()
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .applied && model.scheduledRun(id: "alpha-wed")?.status == .skipped)
        }
    }

    @Test func noEditAndNoOtherBuildStartsDuringTheApply() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            let race = try #require(model.trainingPlan?.goalRace)
            server.hold("POST /plan/generate")
            let apply = Task { await model.applyPlanBuild() }
            try await server.holding("POST /plan/generate")
            #expect(!model.canEdit(run) && !model.canEditPlan && !model.canSavePlan)
            #expect(await model.setSkipped(true, run) == false)
            #expect(await model.saveGoal(race, from: model.trainingPlan) != .saved)
            await model.startPlanBuild()
            model.closePlanBuild()
            #expect(server.count("POST /plan/generate") == 2)
            #expect(server.count("PUT /scheduled-runs/") == 0 && server.count("PUT /plan") == 0)
            server.release("POST /plan/generate")
            await apply.value
            #expect(model.planBuild?.phase == .applied && model.canEdit(run))
        }
    }

    @Test func anOlderAnswerToAnApplyDoesNotReplaceANewerPlan() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.hold("POST /plan/generate")
            let apply = Task { await model.applyPlanBuild() }
            try await server.holding("POST /plan/generate")
            server.accounts["a"]?.plan?.revision = 3
            server.accounts["a"]?.plan?.goalRace?.name = "New goal"
            await model.reloadPlan()
            // No later read can bring the newer plan back.
            server.failures["GET /plan"] = .status(503)
            server.release("POST /plan/generate")
            await apply.value
            #expect(model.trainingPlan?.revision == 3 && model.trainingPlan?.goalRace?.name == "New goal")
        }
    }

    @Test func aFailedAddOfYesterdayIsNotSentWithALaterBuild() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let candidate = WorkoutCandidate(source: Sample.easy, workout: WorkoutTitle(name: "Easy", family: .easy), steps: [], totals: PlannedTotals())
            server.failures["PUT /scheduled-runs/"] = .status(503)
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            let friday = try #require(model.scheduledRun(id: "alpha-fri"))
            #expect(await model.setSkipped(true, friday) == false)
            server.failures = [:]
            phone.clock.advance(86_400)
            await model.startPlanBuild()
            #expect(server.accounts["a"]?.scheduled.contains { $0.date == Sample.today } == false)
            // The edit of a planned run is still sent.
            #expect(server.accounts["a"]?.scheduled.first { $0.id == "alpha-fri" }?.status == .skipped)
        }
    }

    @Test func aFailedRunThatTheRunnerPlannedOnADateKeepsItsEdit() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.failures["PUT /scheduled-runs/"] = .status(503)
            #expect(await model.plan(PlanPick(sheet: UUID(), date: Sample.today, source: Sample.easy)) == false)
            server.failures = [:]
            phone.clock.advance(86_400)
            model.dayMayHaveChanged()
            await model.startPlanBuild()
            #expect(server.accounts["a"]?.scheduled.contains { $0.date == Sample.today } == true)
        }
    }

    /// The first generation gives a run on 23 December, and the rules then move one run and drop it.
    private func withChangingRules(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withRacer { phone, server in
            server.accounts["a"]?.scheduled = []
            await phone.model.refresh()
            await phone.model.startPlanBuild()
            await phone.model.applyPlanBuild()
            #expect(phone.model.schedule?.runs.map(\.id) == ["plan-2026-12-26", "plan-2026-12-28"])
            server.accounts["a"]?.generated.removeFirst()
            server.accounts["a"]?.generated[0].date = "2026-12-29"
            try await body(phone, server)
        }
    }

    private func watchRuns(_ model: LeveretPhoneModel) throws -> String {
        String(decoding: try #require(model.watchPlan.outgoing?.runSetJSON), as: UTF8.self)
    }

    @Test func anApplyRemovesAndMovesRunsAlsoOnTheWatch() async throws {
        try await withChangingRules { phone, server in
            let model = phone.model
            let first = try #require(model.watchPlan.outgoing)
            await model.startPlanBuild()
            #expect(preview(model)?.removed.map(\.id) == ["plan-2026-12-26"])
            #expect(preview(model)?.changed.map(\.after.date) == ["2026-12-29"])
            await model.applyPlanBuild()
            #expect(model.schedule?.runs.map(\.date) == ["2026-12-29"])
            let runs = try watchRuns(model)
            #expect(!runs.contains("plan-2026-12-26") && runs.contains("sr.plan-2026-12-28.2") && runs.contains("2026-12-29"))
            // The watch takes the documents only when they are later than the ones that it has.
            struct Stamp: Decodable { let generatedAt: Int64 }
            var order = WatchPlanOrder()
            for documents in [first, try #require(model.watchPlan.outgoing)] {
                let stamp = try JSONDecoder().decode(Stamp.self, from: try #require(documents.runSetJSON))
                let isTaken = order.acceptContext(contextMs: documents.readAtMs, serverMs: stamp.generatedAt)
                #expect(isTaken)
            }
        }
    }

    @Test(arguments: [false, true])
    func theWatchGetsThePlanAfterAFailedRead(closesSheet: Bool) async throws {
        try await withChangingRules { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.failures = ["GET /runs/next": .status(503), "GET /prepared-runs": .status(503)]
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .applied)
            let old = try watchRuns(model)
            #expect(old.contains("plan-2026-12-26"))
            server.failures = [:]
            if closesSheet {
                model.closePlanBuild()
            } else {
                phone.network.update(connected: false, expensive: false)
                phone.network.update(connected: true, expensive: false)
            }
            try await eventually("the new runs for the watch") { (try? watchRuns(model).contains("plan-2026-12-26")) == false }
        }
    }

    @Test func aLateReadOfTheAccountDoesNotReachTheDemo() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.failures["POST /plan/generate"] = .answerLost
            await model.applyPlanBuild()
            model.closePlanBuild()
            model.disconnect()
            model.startDemo()
            let (plan, runs) = (model.trainingPlan, model.schedule)
            try await Task.sleep(for: .milliseconds(200))
            #expect(model.mode == .demo && model.trainingPlan == plan && model.schedule == runs)
            #expect(phone.files(containing: "City Half").isEmpty)
        }
    }

    @Test func aWeekHasTheDateOfItsMonday() {
        let week = PlanWeekDiff(
            weekStart: "2026-12-14", phase: .build, loadBefore: 0, loadAfter: 0, longKmBefore: 0, longKmAfter: 0, runsBefore: 0, runsAfter: 0,
            kept: 0, fitnessRise: 0
        )
        #expect(GeneratedPlanView.title(week) == "14 Dec, Build")
    }

    @Test func aChangeAfterTheDryRunStopsTheApply() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            server.accounts["a"]?.scheduled.append(Sample.planned("other", on: "2026-12-26", name: "Alpha other"))
            await model.applyPlanBuild()
            #expect(model.planBuild?.phase == .changedElsewhere)
            #expect(server.accounts["a"]?.plan?.generation == nil)
            // The week behind the sheet has the run of the other device.
            #expect(model.scheduledRun(id: "other") != nil)
            await model.startPlanBuild()
            #expect(preview(model)?.added.map(\.date) == ["2026-12-28"])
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
            #expect(model.planBuild?.phase == .notConfirmed)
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
            #expect(await model.move(run, to: "2026-12-27", closing: UUID()))
            #expect(model.scheduledRun(id: "plan-2026-12-26")?.isLocked == true)
            let locked = try #require(model.scheduledRun(id: "plan-2026-12-26"))
            #expect(await model.unlock(locked))
            #expect(model.scheduledRun(id: "plan-2026-12-26")?.isLocked == false)
            #expect(server.accounts["a"]?.scheduled.first { $0.id == "plan-2026-12-26" }?.date == "2026-12-27")
        }
    }

    @Test(arguments: [false, true]) func aSkipAndItsRestoreKeepTheLock(isLocked: Bool) async throws {
        try await withRacer { phone, server in
            let model = phone.model
            await model.startPlanBuild()
            await model.applyPlanBuild()
            if isLocked { #expect(await model.move(try #require(model.scheduledRun(id: "plan-2026-12-26")), to: "2026-12-27", closing: UUID())) }
            for skips in [true, false] {
                #expect(await model.setSkipped(skips, try #require(model.scheduledRun(id: "plan-2026-12-26"))))
                let run = try #require(model.scheduledRun(id: "plan-2026-12-26"))
                #expect((run.status == .skipped) == skips && run.isLocked == isLocked)
                let body = try #require(server.requests.last { $0.method == "PUT" && $0.path.hasPrefix("/scheduled-runs/") }?.body)
                #expect(!String(decoding: body, as: UTF8.self).contains("locked"))
            }
        }
    }

    @Test func aSkipInTheDemoKeepsTheLock() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await model.start()
            model.startDemo()
            let runs = try #require(model.schedule?.runs.filter { $0.origin == .plan && $0.status == .planned })
            let open = try #require(runs.first { !$0.isLocked })
            let locked = try #require(runs.first { $0.isLocked })
            for run in [open, locked] {
                #expect(await model.setSkipped(true, run))
                #expect(model.scheduledRun(id: run.id)?.isLocked == run.isLocked)
            }
            let skipped = try #require(model.scheduledRun(id: open.id))
            #expect(await model.setSkipped(false, skipped))
            #expect(model.scheduledRun(id: open.id)?.isLocked == false)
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
            #expect(await model.addSuggestion(candidate, for: Sample.today))
            #expect(!model.isTodayOpen && model.suggestionRequest == nil)
            #expect(server.accounts["a"]?.scheduled.filter { $0.date == Sample.today }.map(\.source) == [Sample.easy])
        }
    }

    private func todaySources(_ server: FakeServer) -> [WorkoutSource]? {
        server.accounts["a"]?.scheduled.filter { $0.date == Sample.today }.map(\.source)
    }

    /// With `isStored`, the server has the first workout and only its answer is lost.
    @Test(arguments: [true, false])
    func aSecondPickTakesThePlaceOfAnUnconfirmedOne(isStored: Bool) async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            let other = WorkoutCandidate(source: Sample.long, workout: WorkoutTitle(name: "18 km long", family: .long))
            server.failures["PUT /scheduled-runs/"] = isStored ? .answerLost : .status(503)
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            #expect(model.isTodayOpen)
            server.failures = [:]
            #expect(await model.addSuggestion(other, for: Sample.today))
            #expect(todaySources(server) == [Sample.long] && model.planBanner == nil)
            // No waiting edit is left that a build would send.
            await model.startPlanBuild()
            #expect(todaySources(server) == [Sample.long])
            #expect(model.schedule?.runs.filter { $0.date == Sample.today }.count == 1)
        }
    }

    @Test func aSecondPickNeedsAReadOfTheSchedule() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            server.failures = ["PUT /scheduled-runs/": .answerLost, "GET /scheduled-runs": .status(503)]
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            #expect(server.count("PUT /scheduled-runs/") == 1)
        }
    }

    @Test func aPickAfterAClosedBannerSeesTheStoredRun() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            server.failures["PUT /scheduled-runs/"] = .answerLost
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            server.failures = [:]
            model.dismissPlanBanner()
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            try await eventually("the run of today") { !model.isTodayOpen }
            #expect(todaySources(server) == [Sample.easy])
        }
    }

    @Test func aNewDayNeedsNewWorkouts() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            server.accounts["a"]?.scheduled = []
            await model.refresh()
            await model.loadSuggestions()
            phone.clock.advance(86_400)
            #expect(model.suggestions == .idle)
            #expect(await model.addSuggestion(candidate, for: Sample.today) == false)
            #expect(server.accounts["a"]?.scheduled.isEmpty == true)
            await model.loadSuggestions()
            #expect(model.suggestions == .loaded(TodaySuggestions(date: "2026-12-23", candidates: [candidate])))
        }
    }

    @Test func aNewDayRedrawsTheScreens() async throws {
        try await withCandidates { phone, _ in
            let model = phone.model
            let isRedrawn = Mutex(false)
            withObservationTracking { _ = model.today } onChange: { isRedrawn.withLock { $0 = true } }
            model.dayMayHaveChanged()
            #expect(isRedrawn.withLock { $0 })
        }
    }

    @Test func otherSettingsAndAnotherPlanNeedNewWorkouts() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            await model.loadSuggestions()
            await model.refresh()
            // A refresh without a change keeps the answer.
            #expect(model.suggestions == .loaded(TodaySuggestions(date: Sample.today, candidates: [candidate])))
            var settings = model.settings
            settings.cpMode = .manual
            settings.manualCpWatts = 330
            #expect(await model.saveSettings(settings))
            #expect(model.suggestions == .idle)
            await model.loadSuggestions()
            #expect(server.count("POST /workouts/today") == 2)
            #expect(await model.saveGoal(Sample.race, from: model.trainingPlan) == .saved)
            #expect(model.suggestions == .idle)
        }
    }

    @Test func anOlderAnswerDoesNotReplaceANewerOne() async throws {
        try await withCandidates { phone, server in
            let model = phone.model
            server.hold("POST /workouts/today")
            let first = Task { await model.loadSuggestions() }
            try await server.holding("POST /workouts/today")
            server.accounts["a"]?.candidates = []
            await model.loadSuggestions()
            server.release("POST /workouts/today")
            await first.value
            #expect(model.suggestions == .loaded(TodaySuggestions(date: Sample.today, candidates: [])))
        }
    }

    @Test func aDayWithARecordedRunGetsNoWorkout() async throws {
        try await withCandidates { phone, server in
            #expect(phone.model.isTodayOpen)
            server.accounts["a"]?.runs[0].localDate = Sample.today
            await phone.model.refresh()
            #expect(!phone.model.isTodayOpen && phone.model.suggestionRequest == nil)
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
