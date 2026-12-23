import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct GoalRaceTests {
    private var marathon: GoalRace {
        GoalRace(name: "Spring Marathon", date: "2027-04-11", distanceKm: 42.195, targetMinSec: 13_500, targetMaxSec: 13_500)
    }

    private struct Body: Decodable { let goalRace: GoalRace?; let baseRevision: Int? }

    private func bodies(_ server: FakeServer) throws -> [Body] {
        try server.requests.filter { $0.key == "PUT /plan" }.map { try JSONDecoder().decode(Body.self, from: $0.body) }
    }

    private func withRacer(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"] = Sample.racer("Alpha")
            await phone.signIn(as: "a")
            try await body(phone, server)
        }
    }

    @Test func aFirstGoalMakesAPlan() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            #expect(phone.model.trainingPlan == nil && phone.model.canSavePlan)
            #expect(await phone.model.saveGoal(marathon, from: phone.model.trainingPlan) == .saved)
            #expect(phone.model.trainingPlan?.goalRace == marathon && server.accounts["a"]?.plan?.goalRace == marathon)
            let sent = try bodies(server).map(\.baseRevision)
            #expect(sent == [0])
        }
    }

    @Test func aFirstGoalDoesNotReplaceThePlanOfAnotherDevice() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            #expect(phone.model.trainingPlan == nil)
            server.accounts["a"]?.plan = Sample.racer("Alpha").plan
            #expect(await phone.model.saveGoal(marathon, from: nil) == .changedElsewhere(server.accounts["a"]?.plan))
            #expect(server.accounts["a"]?.plan?.goalRace == Sample.race && phone.model.trainingPlan?.goalRace == Sample.race)
        }
    }

    @Test func aNewGoalKeepsTheWeeksAndGivesANewPrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let week = PlanBlockWeek(weekNumber: 1, startDate: "2026-12-21", phase: .base, loadBudget: 300, longRunKm: 14)
            server.accounts["a"]?.plan?.blockWeeks = [week]
            server.accounts["a"]?.plan?.generation = PlanGeneration(stale: false)
            await model.reloadPlan()
            #expect(await model.saveGoal(marathon, from: model.trainingPlan) == .saved)
            let sent = try bodies(server).map(\.baseRevision)
            #expect(sent == [1])
            #expect(server.accounts["a"]?.plan?.blockWeeks == [week])
            #expect(model.trainingPlan?.generation?.stale == true)
            try await eventually("the prediction for the new goal") { model.prediction?.goalRace == marathon }
        }
    }

    @Test func aConflictShowsThePlanOfTheServerAndASecondSaveWins() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.accounts["a"]?.plan?.goalRace?.name = "Other Half"
            server.accounts["a"]?.plan?.revision = 5
            #expect(await model.saveGoal(marathon, from: model.trainingPlan) == .changedElsewhere(server.accounts["a"]?.plan))
            #expect(model.trainingPlan?.goalRace?.name == "Other Half" && server.accounts["a"]?.plan?.goalRace?.name == "Other Half")
            #expect(await model.saveGoal(marathon, from: model.trainingPlan) == .saved)
            #expect(server.accounts["a"]?.plan?.goalRace == marathon)
            let sent = try bodies(server).map(\.baseRevision)
            #expect(sent == [1, 5])
        }
    }

    @Test func aRetryAfterALostAnswerIsNoConflict() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.failures["PUT /plan"] = .answerLost
            #expect(await model.saveGoal(marathon, from: model.trainingPlan) != .saved)
            #expect(model.trainingPlan?.goalRace == Sample.race)
            server.failures = [:]
            #expect(await model.saveGoal(marathon, from: model.trainingPlan) == .saved)
            #expect(model.trainingPlan?.goalRace == marathon && server.accounts["a"]?.plan?.revision == 2)
        }
    }

    @Test func aRaceInThePastIsNotSent() async throws {
        try await withRacer { phone, server in
            var past = marathon
            past.date = "2026-12-21"
            #expect(await phone.model.saveGoal(past, from: phone.model.trainingPlan) == .notSaved("Race date in the past"))
            #expect(server.count("PUT /plan") == 0)
        }
    }

    @Test func aPlanThatDidNotLoadIsNotReplaced() async throws {
        try await withPhone { phone, server in
            server.failures["GET /plan"] = .status(500)
            await phone.signIn(as: "a")
            #expect(await phone.model.saveGoal(marathon, from: phone.model.trainingPlan) != .saved)
            #expect(server.count("PUT /plan") == 0)
        }
    }

    @Test func anAnswerAfterASignOutChangesNothing() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.hold("PUT /plan")
            let save = Task { await model.saveGoal(marathon, from: model.trainingPlan) }
            try await server.holding("PUT /plan")
            model.signOut()
            let plan = model.trainingPlan
            server.release("PUT /plan")
            #expect(await save.value != .saved)
            #expect(model.trainingPlan == plan && phone.files(containing: "Spring Marathon").isEmpty)
        }
    }

    // MARK: A delete

    private let week = PlanBlockWeek(weekNumber: 1, startDate: "2026-12-21", phase: .base, loadBudget: 300, longRunKm: 14)

    @Test func aDeletedGoalKeepsTheWeeksAndEndsThePrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.accounts["a"]?.plan?.blockWeeks = [week]
            await model.reloadPlan()
            #expect(await model.saveGoal(nil, from: model.trainingPlan) == .saved)
            let plan = try #require(server.accounts["a"]?.plan)
            #expect(plan.goalRace == nil && plan.blockWeeks == [week])
            #expect(model.trainingPlan == plan)
            let body = try #require(server.requests.last { $0.key == "PUT /plan" }?.body)
            // The server reads an absent goal as none too. The phone names it.
            #expect(String(decoding: body, as: UTF8.self).contains(#""goalRace":null"#))
            try await eventually("the prediction without a goal") { model.prediction != nil && model.prediction?.goalRace == nil }
            await phone.relaunch()
            #expect(phone.model.trainingPlan?.goalRace == nil)
        }
    }

    @Test func aDeleteDoesNotRemoveTheGoalOfAnotherDevice() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            var edit = GoalEdit(plan: model.trainingPlan, today: Sample.today, unit: .km)
            server.accounts["a"]?.plan?.goalRace = marathon
            server.accounts["a"]?.plan?.revision = 5
            #expect(await model.saveGoal(nil, from: edit.base) == .changedElsewhere(server.accounts["a"]?.plan))
            #expect(server.accounts["a"]?.plan?.goalRace == marathon)
            edit.continue(from: model.trainingPlan)
            let rows = edit.conflictRows(unit: .km, deletes: true)
            #expect(rows.map(\.mine) == ["No goal", "-", "-", "-"] && rows.first?.newer == "Spring Marathon")
            #expect(await model.saveGoal(nil, from: edit.base) == .saved)
            #expect(server.accounts["a"]?.plan?.goalRace == nil)
        }
    }

    /// Another device changed only the weeks, or it deleted the goal too.
    @Test(arguments: [true, false])
    func aDeleteAfterAnotherChangeOfThePlanIsNoConflict(isDeletedElsewhere: Bool) async throws {
        try await withRacer { phone, server in
            let opened = phone.model.trainingPlan
            server.accounts["a"]?.plan?.blockWeeks = [week]
            server.accounts["a"]?.plan?.revision = 5
            if isDeletedElsewhere { server.accounts["a"]?.plan?.goalRace = nil }
            #expect(await phone.model.saveGoal(nil, from: opened) == .saved)
            #expect(server.accounts["a"]?.plan?.goalRace == nil && server.accounts["a"]?.plan?.blockWeeks == [week])
            #expect(phone.model.trainingPlan?.goalRace == nil)
        }
    }

    @Test func aDeleteWithALostAnswerIsNoConflict() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let opened = model.trainingPlan
            server.failures["PUT /plan"] = .answerLost
            #expect(await model.saveGoal(nil, from: opened) != .saved)
            server.failures = [:]
            #expect(await model.saveGoal(nil, from: opened) == .saved)
            #expect(model.trainingPlan?.goalRace == nil && server.accounts["a"]?.plan?.revision == 2)
        }
    }

    // MARK: The form

    /// The form opens, another device stores a goal, and a refresh runs behind the form.
    @Test(arguments: [true, false])
    func aRefreshBehindTheFormKeepsTheConflict(hasPlan: Bool) async throws {
        try await withPhone { phone, server in
            if hasPlan { server.accounts["a"] = Sample.racer("Alpha") }
            await phone.signIn(as: "a")
            let model = phone.model
            var edit = GoalEdit(plan: model.trainingPlan, today: Sample.today, unit: .km)
            edit.entry = GoalEntry(marathon, unit: .km)
            var plan = try #require(Sample.racer("Alpha").plan)
            plan.goalRace?.name = "Newer"
            plan.revision = 7
            server.accounts["a"]?.plan = plan
            await model.refresh()
            #expect(model.trainingPlan == plan)
            #expect(await model.saveGoal(marathon, from: edit.base) == .changedElsewhere(plan))
            #expect(server.accounts["a"]?.plan == plan)
            edit.continue(from: plan)
            #expect(await model.saveGoal(marathon, from: edit.base) == .saved)
            #expect(server.accounts["a"]?.plan?.goalRace == marathon)
        }
    }

    @Test func aChangeOfOnlyTheWeeksIsNoConflict() async throws {
        try await withRacer { phone, server in
            let opened = phone.model.trainingPlan
            let week = PlanBlockWeek(weekNumber: 1, startDate: "2026-12-21", phase: .base, loadBudget: 300, longRunKm: 14)
            server.accounts["a"]?.plan?.blockWeeks = [week]
            server.accounts["a"]?.plan?.revision = 5
            #expect(await phone.model.saveGoal(marathon, from: opened) == .saved)
            #expect(server.accounts["a"]?.plan?.blockWeeks == [week] && server.accounts["a"]?.plan?.goalRace == marathon)
        }
    }

    @Test func anotherGoalAfterALostAnswerIsNoConflict() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let opened = model.trainingPlan
            server.failures["PUT /plan"] = .answerLost
            #expect(await model.saveGoal(marathon, from: opened) != .saved)
            server.failures = [:]
            await model.refresh()
            var later = marathon
            later.date = "2027-04-18"
            #expect(await model.saveGoal(later, from: opened) == .saved)
            #expect(server.accounts["a"]?.plan?.goalRace == later)
        }
    }

    @Test func aGoalFormCountsAsChangedOnlyWithOtherValues() {
        let plan = TrainingPlan(goalRace: Sample.race, blockWeeks: [], adaptations: [], updatedAt: 1, changeSeq: 1, revision: 1)
        for opened in [nil, plan] {
            var edit = GoalEdit(plan: opened, today: Sample.today, unit: .km)
            let name = edit.entry.name
            #expect(!edit.isChanged)
            edit.entry.name = "Other race"
            #expect(edit.isChanged)
            edit.entry.name = name
            #expect(!edit.isChanged)
        }
    }

    @Test func aConflictShowsTheTypedTextOfAnInvalidField() throws {
        var newer = try #require(Sample.racer("Alpha").plan)
        newer.goalRace?.name = "A race with a very long name along the river"
        var edit = GoalEdit(plan: nil, today: Sample.today, unit: .km)
        edit.entry = GoalEntry(marathon, unit: .km)
        edit.entry.time = "3:4"
        edit.continue(from: newer)
        #expect(edit.race(today: Sample.today, unit: .km) == nil)
        let rows = edit.conflictRows(unit: .km)
        #expect(rows.map(\.name) == ["Race", "Race date", "Distance km", "Target time"])
        #expect(rows.first?.mine == "Spring Marathon" && rows.last?.mine == "3:4")
        #expect(rows.first?.newer == newer.goalRace?.name && rows.first?.isText == true)
    }

    @Test(arguments: [true, false])
    func aLostAnswerToAnAdaptationAppliesItOneTime(readsThePlan: Bool) async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let vacation = PlanAdaptation(id: "draft", kind: .vacation, startDate: "2026-12-21", endDate: "2026-12-27", capacityPct: 50)
            server.failures["PUT /plan"] = .answerLost
            #expect(await model.applyAdaptation(vacation) == false)
            server.failures = [:]
            if readsThePlan { await model.refresh() }
            #expect(await model.applyAdaptation(vacation))
            let stored = try #require(server.accounts["a"]?.plan?.adaptations)
            #expect(stored.count == 1 && stored.first?.id != "draft" && model.trainingPlan?.adaptations == stored)
        }
    }
}
