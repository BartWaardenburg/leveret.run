import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct RunTrimTests {
    /// The load and the records of the server describe the run before the trim, so no screen shows them.
    @Test func aTrimWithAFailedRefreshHidesTheOldTotalsAlsoAfterARestart() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            #expect(model.fitness?.series.last?.load == 10)

            server.failures["GET /fitness"] = .status(500)
            let reads = server.count("GET /fitness")
            #expect(await model.trimRun(id: "alpha-run", range: RunTrimRange(startSec: 0, endSec: 300)))
            #expect(model.runs.first?.durationSec == 300)
            #expect(model.fitness == nil && model.records == nil && model.totalsAreOutOfDate)
            try await eventually("failed refresh") { server.count("GET /fitness") > reads && !model.isSyncing }
            #expect(model.fitness == nil)

            await phone.relaunch()
            #expect(phone.model.runs.first?.durationSec == 300)
            #expect(phone.model.fitness == nil && phone.model.totalsAreOutOfDate)

            server.failures = [:]
            await phone.model.refresh()
            #expect(phone.model.fitness?.series.last?.load == 5)
            #expect(!phone.model.totalsAreOutOfDate)
        }
    }

    @Test func aTrimmedRunNeverShowsItsEarlierSamples() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let full = try #require(await model.detail(for: "alpha-run"))
            #expect(full.trim == nil && full.columns.elapsedSec.count == 601)
            // Another device trims the run, and this phone reads only the summary.
            server.accounts["a"]?.runs[0].durationSec = 300
            server.accounts["a"]?.runs[0].changeSeq = 2
            await model.refresh()
            server.isOffline = true
            #expect(await model.detail(for: "alpha-run") == nil)
        }
    }
}
