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
            let seen = try #require(await model.detail(for: "alpha-run"))
            #expect(await model.trimRun(seen, to: RunTrimRange(startSec: 0, endSec: 300)))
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

    // MARK: Two devices

    /// Another device stores `trim`, or only a new change number for the same range.
    private func change(_ server: FakeServer, trim: RunTrimRange?) {
        guard var account = server.accounts["a"], var detail = account.details["alpha-run"] else { return }
        account.runs[0].changeSeq += 1
        (detail.trim, detail.canRestore, detail.run) = (trim, trim != nil, account.runs[0])
        account.details["alpha-run"] = detail
        server.accounts["a"] = account
    }

    private static let wanted = RunTrimRange(startSec: 0, endSec: 300)
    private static let other = RunTrimRange(startSec: 60, endSec: 500)

    @Test func aTrimAndARestoreAreSentAgainWhenOnlyTheNumberChanged() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let seen = try #require(await model.detail(for: "alpha-run"))
            change(server, trim: nil)
            #expect(await model.trimRun(seen, to: Self.wanted))
            #expect(server.accounts["a"]?.details["alpha-run"]?.trim == Self.wanted)
            #expect(server.count("POST /runs/alpha-run/trim") == 2)

            let trimmed = try #require(model.details["alpha-run"])
            change(server, trim: Self.wanted)
            #expect(await model.restoreRun(trimmed))
            #expect(server.accounts["a"]?.details["alpha-run"]?.trim == nil)
            #expect(server.count("POST /runs/alpha-run/restore") == 2)
            #expect(model.errorMessage == nil)
        }
    }

    @Test func aTrimDoesNotReplaceTheRangeOfAnotherDevice() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let seen = try #require(await model.detail(for: "alpha-run"))
            change(server, trim: Self.other)
            #expect(await model.trimRun(seen, to: Self.wanted) == false)
            #expect(server.accounts["a"]?.details["alpha-run"]?.trim == Self.other)
            #expect(model.details["alpha-run"]?.trim == Self.other)
            #expect(model.errorMessage == "Changed on another device")

            // The runner now sees the range of the other device, so the same trim is a choice.
            let newer = try #require(model.details["alpha-run"])
            #expect(await model.trimRun(newer, to: Self.wanted))
            #expect(server.accounts["a"]?.details["alpha-run"]?.trim == Self.wanted)
        }
    }

    @Test func aTrimWithALostAnswerIsStoredOneTime() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let seen = try #require(await model.detail(for: "alpha-run"))
            server.failures["POST /runs/alpha-run/trim"] = .answerLost
            #expect(await model.trimRun(seen, to: Self.wanted) == false)
            server.failures = [:]
            let stored = server.accounts["a"]?.runs[0].changeSeq
            #expect(await model.trimRun(seen, to: Self.wanted))
            #expect(server.accounts["a"]?.runs[0].changeSeq == stored)
            #expect(model.runs.first?.durationSec == 300)
        }
    }
}
