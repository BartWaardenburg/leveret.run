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
