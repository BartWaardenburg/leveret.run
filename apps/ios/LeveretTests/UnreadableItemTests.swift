import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The lists of a server that cannot read some of its stored items.
@MainActor
@Suite struct UnreadableItemTests {
    private func withFullAccount(_ body: @MainActor (TestPhone, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            let shoe = { (id: String) in
                ShoeRecord(
                    id: id, brand: "Brand", model: id, customName: nil, startingKm: 0, limitKm: nil, loggedKm: 0, defaultFamilies: [], retiredAt: nil,
                    changeSeq: 1
                )
            }
            server.accounts["a"]?.shoes = [shoe("shoe-1"), shoe("shoe-2")]
            server.accounts["a"]?.stretches = [
                StretchRecord(id: "hill", name: "Hill", routeId: "alpha-route", distanceM: 400, elevationGainM: 20, avgGradePct: 5, attempts: [], changeSeq: 1),
            ]
            server.accounts["a"]?.workouts = [SavedWorkout(id: "saved", workout: WorkoutTitle(name: "Mine", family: .easy))]
            await phone.signIn(as: "a")
            try await body(phone, server)
        }
    }

    private func ids(_ model: LeveretPhoneModel) -> [[String]] {
        [
            model.runs.map(\.id), model.shoes.map(\.id), model.routes.map(\.id), model.stretches.map(\.id),
            model.workoutLibrary?.saved.map(\.id) ?? [], model.schedule?.runs.map(\.id) ?? [],
        ]
    }

    @Test func eachListKeepsItsUnreadableItemsAndLosesItsDeletedOnes() async throws {
        try await withFullAccount { phone, server in
            let full = [["alpha-run"], ["shoe-1", "shoe-2"], ["alpha-route"], ["hill"], ["saved"], ["alpha-wed", "alpha-fri"]]
            #expect(ids(phone.model) == full)
            server.accounts["a"]?.unreadable = ["alpha-run", "shoe-1", "alpha-route", "hill", "saved", "alpha-wed"]
            await phone.model.refresh()
            #expect(ids(phone.model) == full)

            server.accounts["a"]?.unreadable = []
            server.accounts["a"]?.runs = []
            server.accounts["a"]?.shoes.removeFirst()
            server.accounts["a"]?.routes = []
            server.accounts["a"]?.stretches = []
            server.accounts["a"]?.workouts = []
            server.accounts["a"]?.scheduled.removeFirst()
            await phone.model.refresh()
            #expect(ids(phone.model) == [[], ["shoe-2"], [], [], [], ["alpha-fri"]])
        }
    }

    @Test func eachScreenNamesWhatItLacks() async throws {
        try await withFullAccount { phone, server in
            let documents: [AccountVersions.Document] = [.runs, .shoes, .routes, .stretches, .workouts, .scheduledRuns]
            #expect(documents.map(phone.model.unreadableCount) == [0, 0, 0, 0, 0, 0])
            #expect(phone.model.fitness?.unreadableIds == nil && phone.model.unreadableTimes(distanceM: 5000) == nil)
            server.accounts["a"]?.unreadable = ["alpha-run", "shoe-1", "shoe-2", "alpha-route", "saved", "alpha-wed"]
            server.accounts["a"]?.incompleteStretches = ["hill"]
            server.accounts["a"]?.prediction.unreadableCpDates = ["2026-12-01"]
            await phone.model.refresh()
            #expect(documents.map(phone.model.unreadableCount) == [1, 2, 1, 0, 1, 1])
            #expect(phone.model.fitness?.unreadableIds == ["alpha-run"] && phone.model.fitness?.unreadableCpIds == ["alpha-run"])
            #expect(phone.model.unreadableTimes(distanceM: 5000) == ["alpha-run"] && phone.model.records?.unreadableIds == ["alpha-run"])
            #expect(phone.model.stretches.first?.isIncomplete == true && phone.model.prediction?.unreadableCpDates == ["2026-12-01"])

            // The notices stay after a restart without a connection.
            for key in ["GET /runs", "GET /shoes", "GET /routes", "GET /stretches", "GET /workouts", "GET /scheduled-runs", "GET /fitness"] {
                server.failures[key] = .status(503)
            }
            await phone.relaunch()
            #expect(documents.map(phone.model.unreadableCount) == [1, 2, 1, 0, 1, 1])
            server.failures = [:]
            server.accounts["a"]?.unreadable = []
            await phone.model.refresh()
            #expect(documents.map(phone.model.unreadableCount) == [0, 0, 0, 0, 0, 0])
        }
    }

    @Test func thePredictionStaysWithAnUnreadableRun() async throws {
        try await withPhone { phone, server in
            server.accounts["a"] = Sample.racer("Alpha")
            await phone.signIn(as: "a")
            server.accounts["a"]?.unreadable = ["alpha-run"]
            await phone.model.refresh()
            #expect(phone.model.runs.count == 1 && phone.model.prediction?.goal?.seconds == 6432)
        }
    }

    private struct Watch: Decodable {
        struct Run: Decodable { let id: String; let routeHash: String? }
        let runs: [Run]
    }

    private func watch(_ model: LeveretPhoneModel) throws -> (set: [String: String?], next: [String], routes: [String]) {
        let outgoing = try #require(model.watchPlan.outgoing)
        let set = try JSONDecoder().decode(Watch.self, from: try #require(outgoing.runSetJSON))
        let next = try JSONDecoder().decode(Watch.self, from: try #require(outgoing.nextRunsJSON))
        return (
            Dictionary(uniqueKeysWithValues: set.runs.map { ($0.id, $0.routeHash) }), next.runs.map(\.id),
            model.watchPlan.runSet?.routes.map(\.metadata.routeId) ?? []
        )
    }

    @Test(arguments: [["alpha-wed"], ["alpha-route"], ["alpha-wed", "alpha-route"]])
    func theWatchKeepsAnUnreadableRunAndItsRoute(unreadable: [String]) async throws {
        try await withFullAccount { phone, server in
            let model = phone.model
            let hashes = ["sr.alpha-wed.1": "hash-alpha-route", "sr.alpha-fri.1": nil]
            #expect(try watch(model).set == hashes)
            server.accounts["a"]?.unreadable = Set(unreadable)
            // The second answer must take the items from an answer that already kept them.
            for _ in 0..<2 {
                await model.refresh()
                let documents = try watch(model)
                #expect(documents.set == hashes)
                #expect(documents.next == ["sr.alpha-wed.1", "sr.alpha-fri.1"])
                #expect(documents.routes == ["alpha-route"])
            }
            server.accounts["a"]?.unreadable = []
            server.accounts["a"]?.routes = []
            server.accounts["a"]?.scheduled.removeFirst()
            await model.refresh()
            let documents = try watch(model)
            #expect(documents.set == ["sr.alpha-fri.1": nil] && documents.next == ["sr.alpha-fri.1"] && documents.routes.isEmpty)
        }
    }

    @Test func aWaitingEditOfAnUnreadableRunStays() async throws {
        try await withFullAccount { phone, server in
            let model = phone.model
            server.failures["PUT /scheduled-runs/"] = .status(503)
            #expect(await model.setSkipped(true, try #require(model.scheduledRun(id: "alpha-wed"))) == false)
            server.accounts["a"]?.unreadable = ["alpha-wed"]
            await model.refresh()
            #expect(model.planBanner == .notSaved && model.lostRunIds.isEmpty)
            server.accounts["a"]?.unreadable = []
            server.failures = [:]
            model.retryPlanWrites()
            try await eventually("the stored skip") { server.accounts["a"]?.scheduled.first?.status == .skipped }
            #expect(model.planBanner == nil)
        }
    }

    @Test func anOldPlanEditKeepsItsUnreadableRoute() async throws {
        let account = StoredSession(token: "code-a", userId: "a", deviceId: "phone", method: .passkey)
        try await withPhone(session: account) { phone, server in
            let cache = AccountCaches(root: phone.cacheFolder).cache(scope: account.ownerScope)
            let id = "local-easy-45-2026-12-27"
            try cache.save(
                PlanEditsMigration.StoredEdits(added: [.init(id: id, date: "2026-12-27")], routeFor: [id: "alpha-route"]), key: PlanEditsMigration.editsKey
            )
            server.accounts["a"]?.unreadable = ["alpha-route"]
            await phone.model.start()
            #expect(server.accounts["a"]?.scheduled.last?.date == "2026-12-27")
            #expect(server.accounts["a"]?.scheduled.last?.routeId == "alpha-route")
        }
    }

    // MARK: Incomplete runs

    private static let powers = [(120, 400.0), (300, 350), (600, 320), (1200, 300)].map { PowerCurvePoint(durationSec: $0.0, watts: $0.1) }

    @Test func anIncompleteRunKeepsItsKnownBestPowers() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.runs[0].bestPowers = Self.powers
            server.accounts["a"]?.details["alpha-run"]?.run.bestPowers = Self.powers
            await phone.signIn(as: "a")
            let fit = try #require(phone.model.cpFit)
            #expect(phone.model.runs.first?.isIncomplete != true)
            server.accounts["a"]?.unreadablePowers = ["alpha-run": [300]]
            await phone.model.refresh()
            #expect(phone.model.runs.first?.bestPowers == Self.powers && phone.model.runs.first?.isIncomplete == true)
            #expect(phone.model.cpFit == fit)
            await phone.relaunch()
            #expect(phone.model.runs.first?.bestPowers == Self.powers && phone.model.cpFit == fit)
            // The answers for one run do not name what is missing.
            let detail = try #require(await phone.model.detail(for: "alpha-run"))
            #expect(detail.run.bestPowers == Self.powers)
            let run = try #require(phone.model.runs.first)
            var edit = RunEdit(run)
            edit.title = "Evening"
            #expect(await phone.model.save(edit, of: run) == .saved)
            #expect(phone.model.runs.first?.bestPowers == Self.powers && phone.model.runs.first?.isIncomplete == true)
            server.accounts["a"]?.unreadablePowers = [:]
            await phone.model.refresh()
            #expect(phone.model.runs.first?.isIncomplete != true && phone.model.runs.first?.bestPowers == Self.powers)
        }
    }

    @Test func anIncompleteRunWithoutAKnownPartShowsTheAnswer() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.runs[0].bestPowers = Self.powers
            server.accounts["a"]?.unreadablePowers = ["alpha-run": [300]]
            await phone.signIn(as: "a")
            #expect(phone.model.runs.first?.bestPowers.map(\.durationSec) == [120, 600, 1200])
            #expect(phone.model.runs.first?.isIncomplete == true)
        }
    }

    @Test func aNewRangeTakesNoBestPowerOfTheEarlierRange() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.runs[0].bestPowers = Self.powers
            await phone.signIn(as: "a")
            server.accounts["a"]?.runs[0].durationSec = 500
            server.accounts["a"]?.runs[0].changeSeq = 2
            server.accounts["a"]?.unreadablePowers = ["alpha-run": [300]]
            await phone.model.refresh()
            #expect(phone.model.runs.first?.bestPowers.map(\.durationSec) == [120, 600, 1200])
        }
    }

    // MARK: Planned runs of another week and of the watch

    @Test func anUnreadableRunStaysAfterAChangeOfWeek() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.scheduled.append(Sample.planned("far", on: "2027-02-10", name: "Far"))
            await phone.signIn(as: "a")
            let model = phone.model
            let showFarWeek = { () async in
                for _ in 0..<7 { model.showWeek(movedBy: 1) }
                await model.reloadSchedule()
            }
            await showFarWeek()
            server.accounts["a"]?.unreadable = ["far"]
            await model.reloadSchedule()
            #expect(model.scheduledRun(id: "far") != nil)
            model.showCurrentWeek()
            await model.reloadSchedule()
            await showFarWeek()
            #expect(model.scheduledRun(id: "far") != nil)
            // The server can read its day again, and the run is gone.
            server.accounts["a"]?.unreadable = []
            server.accounts["a"]?.scheduled.removeLast()
            await model.reloadSchedule()
            #expect(model.scheduledRun(id: "far") == nil)
        }
    }

    @Test func aSkippedRunThatIsReadableAgainLeavesTheWatch() async throws {
        try await withFullAccount { phone, server in
            let model = phone.model
            server.accounts["a"]?.unreadable = ["alpha-wed"]
            await model.refresh()
            #expect(try watch(model).set.keys.contains("sr.alpha-wed.1"))
            server.accounts["a"]?.unreadable = []
            let run = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.setSkipped(true, run))
            try await eventually("a watch without the skipped run") {
                (try? watch(model).set.keys.contains { $0.hasPrefix("sr.alpha-wed") }) == false
            }
        }
    }
}
