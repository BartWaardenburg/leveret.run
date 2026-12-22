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
            #expect(await phone.model.saveGoal(marathon) == .saved)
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
            #expect(await phone.model.saveGoal(marathon) == .changedElsewhere)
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
            #expect(await model.saveGoal(marathon) == .saved)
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
            #expect(await model.saveGoal(marathon) == .changedElsewhere)
            #expect(model.trainingPlan?.goalRace?.name == "Other Half" && server.accounts["a"]?.plan?.goalRace?.name == "Other Half")
            #expect(await model.saveGoal(marathon) == .saved)
            #expect(server.accounts["a"]?.plan?.goalRace == marathon)
            let sent = try bodies(server).map(\.baseRevision)
            #expect(sent == [1, 5])
        }
    }

    @Test func aRetryAfterALostAnswerIsNoConflict() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.failures["PUT /plan"] = .answerLost
            #expect(await model.saveGoal(marathon) != .saved)
            #expect(model.trainingPlan?.goalRace == Sample.race)
            server.failures = [:]
            #expect(await model.saveGoal(marathon) == .saved)
            #expect(model.trainingPlan?.goalRace == marathon && server.accounts["a"]?.plan?.revision == 2)
        }
    }

    @Test func aRaceInThePastIsNotSent() async throws {
        try await withRacer { phone, server in
            var past = marathon
            past.date = "2026-12-21"
            #expect(await phone.model.saveGoal(past) == .notSaved("Race date in the past"))
            #expect(server.count("PUT /plan") == 0)
        }
    }

    @Test func aPlanThatDidNotLoadIsNotReplaced() async throws {
        try await withPhone { phone, server in
            server.failures["GET /plan"] = .status(500)
            await phone.signIn(as: "a")
            #expect(await phone.model.saveGoal(marathon) != .saved)
            #expect(server.count("PUT /plan") == 0)
        }
    }

    @Test func anAnswerAfterASignOutChangesNothing() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.hold("PUT /plan")
            let save = Task { await model.saveGoal(marathon) }
            try await server.holding("PUT /plan")
            model.signOut()
            let plan = model.trainingPlan
            server.release("PUT /plan")
            #expect(await save.value != .saved)
            #expect(model.trainingPlan == plan && phone.files(containing: "Spring Marathon").isEmpty)
        }
    }
}
