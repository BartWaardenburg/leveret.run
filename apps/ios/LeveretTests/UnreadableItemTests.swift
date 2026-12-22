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
}
