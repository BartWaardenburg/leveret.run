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

    @Test func theRaceMarkGivesANewPrediction() async throws {
        try await withRacer { phone, server in
            let model = phone.model
            let run = try #require(model.run(id: "alpha-run"))
            #expect(await model.updateRun(id: run.id, patch: RunPatch(
                from: run, title: run.title ?? "", family: run.family, shoeId: run.shoeId, effort: run.effort, note: "", surface: nil, isRace: true
            )))
            #expect(model.run(id: "alpha-run")?.isRace == true)
            #expect(server.accounts["a"]?.runs.first?.isRace == true)
            try await eventually("the range of the own races") { model.prediction?.goal?.rangeSource == .ownRaces }
        }
    }

    @Test func anUnchangedRaceMarkIsNotSent() {
        let run = Sample.run(id: "r", title: "Loop")
        let patch = { (isRace: Bool) in RunPatch(from: run, title: "Loop", family: nil, shoeId: nil, effort: nil, note: "", surface: nil, isRace: isRace) }
        #expect(patch(false).isRace.isUnchanged)
        #expect(!patch(true).isRace.isUnchanged)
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
