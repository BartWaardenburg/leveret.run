import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The names of routes and stretches, the delete of a stretch, and the search for its attempts.
@MainActor
@Suite struct StretchTests {
    private static func stretch(_ matching: StretchMatching? = .done, attempts: [(String, Double)] = []) -> StretchRecord {
        StretchRecord(
            id: "hill", name: "Hill", routeId: nil, distanceM: 500, elevationGainM: 20, avgGradePct: 4,
            attempts: attempts.enumerated().map { index, attempt in
                .init(id: "hill-\(index)", stretchId: "hill", runId: "run-\(index)", date: attempt.0, elapsedSeconds: attempt.1)
            },
            changeSeq: 3, matching: matching
        )
    }

    /// Signs in with the stretch and gives it with the route as the runner sees them.
    private func withItems(_ body: (TestPhone, FakeServer, [NamedItem]) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.stretches = [Self.stretch()]
            await phone.signIn(as: "a")
            let route = try #require(phone.model.routes.first)
            let stretch = try #require(phone.model.stretches.first)
            try await body(phone, server, [.route(route), .stretch(stretch)])
        }
    }

    @Test func aRouteAndAStretchTakeAnotherName() async throws {
        try await withItems { phone, server, items in
            for item in items { #expect(await phone.model.rename(item, to: "New name") == .saved) }
            #expect(phone.model.routes.map(\.name) == ["New name"] && phone.model.stretches.map(\.name) == ["New name"])
            #expect(server.accounts["a"]?.routes.map(\.name) == ["New name"])
            #expect(server.accounts["a"]?.stretches.map(\.name) == ["New name"])
        }
    }

    @Test func aFailedRenameKeepsTheNameAndShowsAnError() async throws {
        try await withItems { phone, server, items in
            (server.failures["PATCH /routes/"], server.failures["PATCH /stretches/"]) = (.status(500), .status(500))
            for item in items {
                phone.model.errorMessage = nil
                #expect(await phone.model.rename(item, to: "New name") == .notSaved)
                #expect(phone.model.errorMessage != nil)
            }
            #expect(phone.model.stretches.map(\.name) == ["Hill"])
        }
    }

    /// The delete of a route changes its stretches too, so the change number alone is no conflict.
    @Test func onlyAnotherNameIsAConflict() async throws {
        try await withItems { phone, server, items in
            server.accounts["a"]?.routes[0].changeSeq += 4
            server.accounts["a"]?.stretches[0].changeSeq += 4
            for item in items { #expect(await phone.model.rename(item, to: "New name") == .saved) }

            // `items` holds the names that the runner saw. Another device now has a newer name.
            for item in items {
                guard case let .changedElsewhere(newer) = await phone.model.rename(item, to: "Third name") else {
                    Issue.record("No conflict")
                    continue
                }
                #expect(newer.name == "New name")
                #expect(await phone.model.rename(newer, to: "Third name") == .saved)
            }
        }
    }

    @Test func aDeletedStretchLeavesThePhone() async throws {
        try await withItems { phone, server, _ in
            let seen = try #require(phone.model.stretches.first)
            server.failures["DELETE /stretches/"] = .status(500)
            #expect(await !phone.model.deleteStretch(seen))
            #expect(phone.model.stretches.count == 1 && phone.model.errorMessage != nil)

            server.failures = [:]
            server.accounts["a"]?.stretches[0].name = "Renamed"
            server.accounts["a"]?.stretches[0].changeSeq += 1
            #expect(await !phone.model.deleteStretch(seen))
            #expect(phone.model.stretches.map(\.name) == ["Renamed"])

            server.accounts["a"]?.stretches[0].changeSeq += 1
            #expect(await phone.model.deleteStretch(try #require(phone.model.stretches.first)))
            #expect(phone.model.stretches.isEmpty && server.accounts["a"]?.stretches.isEmpty == true)
            // A stretch that another device deleted is gone, which the runner wants.
            #expect(await phone.model.deleteStretch(seen))
        }
    }

    /// The runner confirmed the delete of a stretch in use, so an archive on another device needs a new answer.
    @Test func aStretchThatAnotherDeviceArchivedStays() async throws {
        try await withItems { phone, server, _ in
            let seen = try #require(phone.model.stretches.first)
            #expect(phone.model.activeStretches.map(\.id) == ["hill"])
            server.accounts["a"]?.stretches[0].archivedAt = 1_766_000_000_000
            server.accounts["a"]?.stretches[0].changeSeq += 1

            #expect(await !phone.model.deleteStretch(seen))
            #expect(phone.model.errorMessage != nil)
            #expect(server.accounts["a"]?.stretches.count == 1)
            #expect(phone.model.stretches.first?.archivedAt == 1_766_000_000_000)
            #expect(phone.model.activeStretches.isEmpty)

            #expect(await phone.model.deleteStretch(try #require(phone.model.stretches.first)))
            #expect(server.accounts["a"]?.stretches.isEmpty == true)
        }
    }

    @Test func aStretchThatAnotherDeviceTookBackStays() async throws {
        try await withPhone { phone, server in
            var archived = Self.stretch()
            archived.archivedAt = 1_766_000_000_000
            server.accounts["a"]?.stretches = [archived]
            await phone.signIn(as: "a")
            let seen = try #require(phone.model.stretches.first)
            #expect(phone.model.activeStretches.isEmpty)
            server.accounts["a"]?.stretches[0].archivedAt = nil
            server.accounts["a"]?.stretches[0].changeSeq += 1
            #expect(await !phone.model.deleteStretch(seen))
            #expect(phone.model.activeStretches.map(\.id) == ["hill"])
        }
    }

    @Test func thePhoneFollowsTheSearchUntilItsEnd() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.stretches = [Self.stretch(.pending)]
            await phone.signIn(as: "a")
            #expect(phone.model.searchesAttempts)
            #expect(phone.model.stretches.first?.matching?.notice == "Searching runs")
            let following = Task { await phone.model.followAttemptSearch(every: .milliseconds(5)) }
            try await Task.sleep(for: .milliseconds(30))
            #expect(phone.model.searchesAttempts)
            server.accounts["a"]?.stretches = [Self.stretch(.done, attempts: [("2026-12-01", 100)])]
            await following.value
            #expect(phone.model.stretches.first?.attempts.count == 1 && !phone.model.searchesAttempts)
            #expect(phone.model.stretches.first?.matching?.notice == nil)
        }
    }

    @Test func theAverageUsesTheLast90Days() {
        let stretch = Self.stretch(attempts: [("2026-01-01", 60), ("2026-12-01", 100), ("2026-12-20", 110)])
        #expect(stretch.newestFirst.map(\.elapsedSeconds) == [110, 100, 60])
        #expect(stretch.bestSeconds == 60 && stretch.averageSeconds == 105)
        #expect(Self.stretch().averageSeconds == nil)
    }

    @Test func aStretchOfAnOlderServerHasNoSearchState() throws {
        let json = #"{"id":"s","name":"S","routeId":null,"distanceM":1,"elevationGainM":0,"avgGradePct":0,"attempts":[],"changeSeq":1}"#
        #expect(try JSONDecoder().decode(StretchRecord.self, from: Data(json.utf8)).matching == nil)
    }
}
