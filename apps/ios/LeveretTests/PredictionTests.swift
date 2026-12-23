import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct PredictionTests {
    /// Runs `body` with the account `a` of a runner with a goal race.
    private func withRacer(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"] = Sample.racer("Alpha")
            await phone.signIn(as: "a")
            try await body(phone, server)
        }
    }

    @Test func theWidgetShowsTheGoalPredictionOfTheApp() async throws {
        try await withRacer { phone, server in
            #expect(phone.model.prediction?.goal?.seconds == 6432)
            try await eventually("the goal in the snapshot") { phone.snapshots.load()?.fitness?.goal?.seconds == 6432 }
            server.accounts["a"]?.prediction = Sample.prediction(seconds: 6400)
            await phone.model.refresh()
            #expect(phone.model.prediction?.goal?.seconds == 6400)
            try await eventually("the new goal in the snapshot") { phone.snapshots.load()?.fitness?.goal?.seconds == 6400 }
        }
    }

    @Test func anOfflineStartShowsTheCachedPrediction() async throws {
        try await withRacer { phone, server in
            server.isOffline = true
            await phone.relaunch()
            #expect(phone.model.prediction?.goal?.seconds == 6432)
        }
    }

    @Test func aFailedReadShowsAndARetryGivesTheValue() async throws {
        try await withPhone { phone, server in
            server.accounts["a"] = Sample.racer("Alpha")
            server.failures["GET /prediction"] = .status(500)
            await phone.signIn(as: "a")
            #expect(phone.model.prediction == nil && phone.model.predictionFailed)
            server.failures = [:]
            await phone.model.reloadPrediction()
            #expect(phone.model.prediction?.goal?.seconds == 6432 && !phone.model.predictionFailed)
        }
    }

    @Test func eachRefusalArrives() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            #expect(phone.model.prediction?.refusal == .noCp)
            server.accounts["a"]?.prediction = PredictionDocument(cpWatts: 270, refusal: .tooFewRuns)
            await phone.model.refresh()
            #expect(phone.model.prediction?.refusal == .tooFewRuns)
            #expect(phone.snapshots.load()?.fitness?.goal == nil)
        }
    }

    @Test func aPredictionThatArrivesAfterASignOutChangesNothing() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.accounts["a"]?.prediction = Sample.prediction(seconds: 6111)
            server.hold("GET /prediction")
            let read = Task { await model.reloadPrediction() }
            try await server.holding("GET /prediction")
            model.signOut()
            let demo = model.prediction
            server.release("GET /prediction")
            await read.value
            #expect(model.prediction == demo && demo?.goal?.seconds != 6111)
            #expect(phone.files(containing: "City Half").isEmpty)
        }
    }

    @Test func theNextAccountGetsItsOwnPrediction() async throws {
        try await withRacer { phone, server in
            server.failures["GET /prediction"] = .status(500)
            await phone.signIn(as: "b")
            #expect(phone.model.prediction == nil)
            server.failures = [:]
            await phone.model.reloadPrediction()
            #expect(phone.model.prediction?.refusal == .noCp)
            #expect(phone.files(containing: "City Half").isEmpty)
        }
    }

    /// The facts that another device can change.
    enum Change: CaseIterable { case goal, criticalPower, race }

    @Test(arguments: Change.allCases)
    func aPredictionForOtherFactsIsHiddenAlsoAfterAnOfflineStart(change: Change) async throws {
        try await withRacer { phone, server in
            try await eventually("the goal in the snapshot") { phone.snapshots.load()?.fitness?.goal?.seconds == 6432 }
            server.accounts["a"]?.details["alpha-run"]?.predictionEffect = PredictionEffect(distanceM: 21097.5, beforeSeconds: 6500, afterSeconds: 6432)
            server.failures["GET /prediction"] = .status(500)
            switch change {
            case .goal: server.accounts["a"]?.plan?.goalRace?.targetMinSec = 6000
            case .criticalPower:
                server.accounts["a"]?.settings.cpMode = .manual
                server.accounts["a"]?.settings.manualCpWatts = 330
            case .race: server.accounts["a"]?.runs[0].isRace = true
            }
            await phone.model.refresh()
            #expect(phone.model.prediction == nil && phone.model.predictionFailed)
            let detail = try #require(await phone.model.detail(for: "alpha-run"))
            #expect(phone.model.predictionEffect(of: detail) == nil)
            try await eventually("a snapshot without the goal") { phone.snapshots.load().map { $0.fitness?.goal == nil } == true }
            server.isOffline = true
            await phone.relaunch()
            #expect(phone.model.prediction == nil)
            try await Task.sleep(for: .milliseconds(400))
            #expect(phone.snapshots.load().map { $0.fitness?.goal == nil } == true)
        }
    }

    @Test func aNewGoalOfAnotherDeviceGivesANewPrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.accounts["a"]?.plan?.goalRace?.name = "New Marathon"
            server.accounts["a"]?.plan?.revision = 2
            server.hold("GET /prediction")
            await model.reloadPlan()
            #expect(model.trainingPlan?.goalRace?.name == "New Marathon" && model.prediction == nil)
            try await server.holding("GET /prediction")
            server.release("GET /prediction")
            try await eventually("the prediction for the new goal") { model.prediction?.goalRace?.name == "New Marathon" }
        }
    }

    @Test func aPredictionForANewerGoalReadsThePlan() async throws {
        try await withRacer { phone, server in
            server.accounts["a"]?.plan?.goalRace?.name = "New Marathon"
            server.accounts["a"]?.plan?.revision = 2
            await phone.model.reloadPrediction()
            #expect(phone.model.trainingPlan?.goalRace?.name == "New Marathon")
            #expect(phone.model.prediction?.goalRace?.name == "New Marathon")
        }
    }

    @Test func aGoalThatChangesDuringARefreshGivesOneMoreRead() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let reads = server.count("GET /plan")
            server.hold("GET /runs")
            let refresh = Task { await model.refresh() }
            try await server.holding("GET /runs")
            try await eventually("the read of the plan") { server.count("GET /plan") > reads }
            // The phone has the old goal of this refresh. Its prediction starts after the runs and has the new one.
            server.accounts["a"]?.plan?.goalRace?.name = "New Marathon"
            server.accounts["a"]?.plan?.revision = 2
            server.release("GET /runs")
            await refresh.value
            #expect(model.trainingPlan?.goalRace?.name == "New Marathon" && model.prediction?.goalRace?.name == "New Marathon")
            #expect(server.count("GET /plan") == reads + 2)
        }
    }

    @Test func aManualCriticalPowerGivesANewPrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            var settings = model.settings
            settings.cpMode = .manual
            settings.manualCpWatts = 330
            server.hold("GET /prediction")
            #expect(await model.saveSettings(settings))
            #expect(model.prediction == nil)
            try await server.holding("GET /prediction")
            server.release("GET /prediction")
            try await eventually("the prediction for the new critical power") { model.prediction?.cpWatts == 330 }
        }
    }

    @Test func theRaceMarkGivesANewPrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let run = try #require(model.run(id: "alpha-run"))
            server.hold("GET /prediction")
            var edit = RunEdit(run)
            edit.race = .yes
            #expect(await model.save(edit, of: run) == .saved)
            #expect(model.run(id: "alpha-run")?.isRace == true)
            #expect(server.accounts["a"]?.runs.first?.isRace == true)
            // The old value goes before the new one arrives.
            #expect(model.prediction == nil)
            try await server.holding("GET /prediction")
            server.release("GET /prediction")
            try await eventually("the range of the own races") { model.prediction?.goal?.rangeSource == .ownRaces }
        }
    }

    @Test func aNewTitleKeepsThePrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let reads = server.count("GET /prediction")
            var run = try #require(model.run(id: "alpha-run"))
            var edit = RunEdit(run)
            edit.title = "Evening"
            #expect(await model.save(edit, of: run) == .saved)
            run = try #require(model.run(id: "alpha-run"))
            #expect(run.changeSeq == 2 && model.prediction?.goal?.seconds == 6432)
            #expect(server.count("GET /prediction") == reads)
        }
    }

    @Test func theDemoFollowsItsGoalRace() async throws {
        let model = LeveretPhoneModel.demo()
        let race = try #require(model.trainingPlan?.goalRace)
        #expect(race.date > model.today && model.prediction?.goalRace == race)
        var next = race
        next.distanceKm = 10
        #expect(await model.saveGoal(next, from: model.trainingPlan) == .saved)
        #expect(model.prediction?.goal?.distanceM == 10_000)
    }

    @Test func theAutomaticMarkGivesTheRaceBackToTheGoal() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            server.accounts["a"]?.runs[0].raceMark = .automatic
            await model.refresh()
            var run = try #require(model.run(id: "alpha-run"))
            var edit = RunEdit(run)
            #expect(edit.race == .automatic)
            edit.race = .yes
            #expect(await model.save(edit, of: run) == .saved)
            run = try #require(model.run(id: "alpha-run"))
            #expect(run.isRace == true && run.raceMark == .chosen && RunEdit(run).race == .yes)
            edit = RunEdit(run)
            edit.race = .automatic
            #expect(await model.save(edit, of: run) == .saved)
            let body = try #require(server.requests.last { $0.key == "PATCH /runs/alpha-run" }?.body)
            let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
            #expect(sent["raceMark"] as? String == "automatic" && sent["isRace"] == nil)
            run = try #require(model.run(id: "alpha-run"))
            #expect(run.isRace == false && RunEdit(run).race == .automatic)
        }
    }

    @Test func anOlderServerKnowsOnlyYesAndNo() throws {
        var run = Sample.run(id: "r", title: "Loop")
        #expect(run.raceChoice == .no)
        run.isRace = true
        #expect(run.raceChoice == .yes)
        let mark = try JSONDecoder().decode([RaceMark].self, from: Data(#"["automatic", "later"]"#.utf8))
        #expect(mark == [.automatic, .chosen])
        let race = run
        let patch = { (choice: RaceChoice) in RunPatch(from: race, title: "Loop", family: nil, shoeId: nil, effort: nil, note: "", surface: nil, race: choice) }
        #expect(patch(.yes).race.isUnchanged)
        #expect(String(decoding: try JSONEncoder().encode(patch(.no)), as: UTF8.self) == #"{"isRace":false}"#)
        #expect(patch(.no).applied(to: run).isRace == false && patch(.no).applied(to: run).raceMark == nil)
    }

    @Test func theReviewReadsTheChangeFromTheNewestHistory() async throws {
        try await withRacer { phone, server in
            let point = { (date: String, seconds: Double, id: String?) in
                PredictionPoint(date: date, distanceM: 21097.5, seconds: seconds, lowSeconds: seconds - 1, highSeconds: seconds + 1, runId: id)
            }
            server.accounts["a"]?.details["alpha-run"]?.predictionEffect = PredictionEffect(distanceM: 21097.5, beforeSeconds: 1, afterSeconds: 2)
            server.accounts["a"]?.prediction = Sample.prediction(seconds: 6432, history: [point("2026-12-19", 6462, "older"), point("2026-12-21", 6432, "alpha-run")])
            await phone.model.refresh()
            let detail = try #require(await phone.model.detail(for: "alpha-run"))
            let effect = phone.model.predictionEffect(of: detail)
            #expect(effect?.beforeSeconds == 6462 && effect?.afterSeconds == 6432)
        }
    }
}
