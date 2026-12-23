import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The scale of the power values on the phone, and the loads that are an estimate.
@MainActor
@Suite struct PowerSourceTests {
    /// A power curve of 3 efforts on the model of `cp`.
    private static func curve(cp: Double) -> [PowerCurvePoint] {
        [180, 360, 720].map { PowerCurvePoint(durationSec: $0, watts: cp + 18_000 / Double($0)) }
    }

    private static func run(_ id: String, _ source: RunPowerSource?, cp: Double) -> RunRecord {
        var run = Sample.run(id: id, title: id)
        run.powerSource = source
        run.bestPowers = curve(cp: cp)
        return run
    }

    /// An account whose watch runs give about 50 W more than its pod runs.
    private func withTwoSources(active: RunPowerSource?, _ body: @MainActor (LeveretPhoneModel, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.runs = [Self.run("pod-run", .pod, cp: 280), Self.run("watch-run", .watch, cp: 330)]
            server.accounts["a"]?.powerSource = active
            await phone.signIn(as: "a")
            try await body(phone.model, server)
        }
    }

    @Test func theFitUsesOnlyTheRunsOfTheActiveSource() async throws {
        try await withTwoSources(active: .pod) { model, server in
            let fit = try #require(model.cpFit)
            #expect(abs(fit.cpWatts - 280) < 0.5 && model.cpProposal == nil)
            #expect(model.powerEnvelope == Self.curve(cp: 280) && model.runsOnActiveScale.map(\.id) == ["pod-run"])
            #expect(model.shownCp == CriticalPowerInUse(watts: 280, source: .pod))

            server.accounts["a"]?.powerSource = .watch
            await model.refresh()
            #expect(model.powerEnvelope == Self.curve(cp: 330))
            #expect(model.cpProposal == CpProposal(fittedWatts: 330, currentWatts: 280))
        }
    }

    @Test func aRunWithAnUnknownSourceCounts() async throws {
        try await withTwoSources(active: .pod) { model, server in
            server.accounts["a"]?.runs = [Self.run("old-run", nil, cp: 300), Self.run("import", .unknown, cp: 290), Self.run("watch-run", .watch, cp: 330)]
            await model.refresh()
            #expect(model.powerEnvelope == Self.curve(cp: 300) && model.runsOnActiveScale.map(\.id).sorted() == ["import", "old-run"])
        }
    }

    @Test func anAcceptedProposalHasTheSourceOfItsRuns() async throws {
        try await withTwoSources(active: .watch) { model, server in
            let proposal = try #require(model.cpProposal)
            #expect(await model.acceptCp(proposal))
            #expect(try settingsBody(server)["manualCpSource"] as? String == "watch")
            // The source of the manual value stays when another source becomes active.
            server.accounts["a"]?.powerSource = .pod
            await model.refresh()
            #expect(model.shownCp == CriticalPowerInUse(watts: 330, source: .watch) && model.currentCp?.source == .watch)
        }
    }

    @Test func aNewPowerSourceModeReadsTheAccountAgain() async throws {
        try await withTwoSources(active: .pod) { model, server in
            var changed = model.settings
            changed.powerSourceMode = .watch
            #expect(await model.saveSettings(changed))
            #expect(try settingsBody(server)["powerSourceMode"] as? String == "watch")
            try await eventually("the values of the other source") { model.activePowerSource == .watch && model.cpFit.map { $0.cpWatts > 329 } == true }
        }
    }

    // MARK: The targets of the watch

    /// The critical power and its source in the prepared runs that the phone sends to the watch.
    private func watchTargets(_ model: LeveretPhoneModel) -> [String] {
        guard let json = model.watchPlan.outgoing?.runSetJSON,
              let document = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any]
        else { return [] }
        return ["\(document["cpWatts"] ?? "-")", document["cpSource"] as? String ?? "-"]
    }

    /// The server makes the targets again for each of these changes, so the phone must read them again.
    @Test func eachChangeOfTheCriticalPowerReadsTheTargetsAgain() async throws {
        try await withTwoSources(active: .pod) { model, _ in
            #expect(watchTargets(model) == ["280", "pod"])
            var manual = model.settings
            (manual.cpMode, manual.manualCpWatts, manual.manualCpSource) = (.manual, 300, .watch)
            #expect(await model.saveSettings(manual))
            try await eventually("the targets of the manual value") { watchTargets(model) == ["300", "watch"] }
            var value = model.settings
            value.manualCpWatts = 310
            #expect(await model.saveSettings(value))
            try await eventually("the targets of the new value") { watchTargets(model) == ["310", "watch"] }
            var source = model.settings
            source.manualCpSource = .pod
            #expect(await model.saveSettings(source))
            try await eventually("the source of the value") { watchTargets(model) == ["310", "pod"] }
            var fitted = model.settings
            fitted.cpMode = .auto
            #expect(await model.saveSettings(fitted))
            try await eventually("the targets of the fitted value") { watchTargets(model) == ["280", "pod"] }
        }
    }

    @Test func anAcceptedProposalReadsTheTargetsAgain() async throws {
        try await withTwoSources(active: .watch) { model, _ in
            let proposal = try #require(model.cpProposal)
            #expect(await model.acceptCp(proposal))
            try await eventually("the targets of the accepted value") { watchTargets(model) == ["330", "watch"] }
        }
    }

    /// A refused save can still bring a new critical power of another device.
    @Test func aRefusedSaveReadsTheTargetsOfTheOtherDevice() async throws {
        try await withTwoSources(active: .pod) { model, server in
            var changed = model.settings
            changed.powerSmoothingSec = 10
            var newer = model.settings
            (newer.powerSmoothingSec, newer.cpMode, newer.manualCpWatts, newer.manualCpSource) = (30, .manual, 300, .watch)
            newer.changeSeq += 1
            server.accounts["a"]?.settings = newer
            #expect(await model.saveSettings(changed, from: model.settings) == .changedElsewhere)
            try await eventually("the targets of the other device") { watchTargets(model) == ["300", "watch"] }
        }
    }

    @Test func anotherSettingReadsNothingAgain() async throws {
        try await withTwoSources(active: .pod) { model, server in
            let reads = server.count("GET /prepared-runs")
            var changed = model.settings
            changed.powerSmoothingSec = 10
            #expect(await model.saveSettings(changed))
            try await Task.sleep(for: .milliseconds(200))
            #expect(server.count("GET /prepared-runs") == reads)
        }
    }

    // MARK: The proposal

    /// The pod and the watch do not give the same watts, so a fit of one is not news about a value of the other.
    @Test func aFitOfAnotherSourceGivesNoProposal() async throws {
        try await withTwoSources(active: .watch) { model, server in
            for (source, proposal) in [(RunPowerSource.pod, nil), (.watch, 330), (nil, 330), (.unknown, 330)] as [(RunPowerSource?, Int?)] {
                var settings = try #require(server.accounts["a"]?.settings)
                (settings.cpMode, settings.manualCpWatts, settings.manualCpSource) = (.manual, 300, source)
                server.accounts["a"]?.settings = settings
                await model.refresh()
                #expect(model.cpProposal?.fittedWatts == proposal, "\(String(describing: source))")
            }
        }
    }

    private func settingsBody(_ server: FakeServer) throws -> [String: Any] {
        let body = try #require(server.requests.last { $0.key == "PATCH /settings" }?.body)
        return try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
    }

    // MARK: Loads

    @Test func aLoadFromTheOtherSourceMarksItsDayAndItsWeek() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.runs[0].load = 40
            server.accounts["a"]?.runs[0].loadBasis = .otherSource
            // The load of the fake server is on this day.
            server.accounts["a"]?.runs[0].localDate = Sample.today
            await phone.signIn(as: "a")
            let model = phone.model
            #expect(model.runs[0].loadValue?.text == "~40" && model.estimatedLoadDays == [Sample.today])
            #expect(model.lastSevenDays.map { $0.load?.isEstimate } == [false, false, false, false, false, false, true])
            #expect(model.weekSummary(containing: Sample.today).doneLoad == LoadValue(10, isEstimate: true))

            server.accounts["a"]?.runs[0].loadBasis = .criticalPower
            await model.refresh()
            #expect(model.weekSummary(containing: Sample.today).doneLoad == LoadValue(10))
        }
    }

    // MARK: The source of one run

    @Test func theRunnerGivesARunItsSource() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.runs[0].powerSource = .unknown
            await phone.signIn(as: "a")
            let run = try #require(phone.model.runs.first)
            var edit = RunEdit(run)
            edit.powerSource = .pod
            #expect(await phone.model.save(edit, of: run) == .saved)
            #expect(server.accounts["a"]?.runs[0].powerSource == .pod && phone.model.runs.first?.powerSource == .pod)

            // Another device gave the run another source after this edit began.
            server.accounts["a"]?.runs[0].powerSource = .watch
            server.accounts["a"]?.runs[0].changeSeq += 1
            let changed = try #require(server.accounts["a"]?.runs[0])
            server.accounts["a"]?.details["alpha-run"]?.run = changed
            edit.powerSource = .unknown
            let opened = try #require(phone.model.runs.first)
            guard case let .changedElsewhere(newer) = await phone.model.save(edit, of: opened) else {
                Issue.record("The source of the other device is lost")
                return
            }
            #expect(edit.resolved(from: opened, newer: newer).conflicts == [.powerSource])
        }
    }

    /// An older server sends no source and does not take one.
    @Test func aRunWithoutASourceSendsNone() throws {
        let run = Sample.run(id: "r", title: "Loop")
        var edit = RunEdit(run)
        edit.title = "Evening"
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(edit.patch(from: run))) as? [String: Any]
        #expect(body?.keys.sorted() == ["baseChangeSeq", "title"])
    }
}
