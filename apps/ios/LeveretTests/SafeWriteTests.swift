import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The edits of a run, and the new routes and shoes, after a lost answer or a change of another device.
@MainActor
@Suite struct SafeWriteTests {
    private struct Sent: Decodable { let id: String?; let title: String?; let note: String?; let baseChangeSeq: Int? }

    private func sent(_ server: FakeServer, _ key: String) throws -> [Sent] {
        try server.requests.filter { $0.key == key }.map { try JSONDecoder().decode(Sent.self, from: $0.body) }
    }

    /// Changes the run on the server, as another device or a new calculation does.
    private func change(_ server: FakeServer, _ body: (inout RunRecord) -> Void) throws {
        var run = try #require(server.accounts["a"]?.runs.first)
        body(&run)
        run.changeSeq += 1
        server.accounts["a"]?.runs[0] = run
        server.accounts["a"]?.details[run.id]?.run = run
    }

    private func withRun(_ body: @MainActor (LeveretPhoneModel, FakeServer, RunRecord) async throws -> Void) async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            try await body(phone.model, server, try #require(phone.model.run(id: "alpha-run")))
        }
    }

    // MARK: Run edits

    @Test func anEditAfterANewCalculationGoesAgainByItself() async throws {
        try await withRun { model, server, run in
            try change(server) { $0.load = 61 }
            var edit = RunEdit(run)
            edit.title = "Evening"
            #expect(await model.save(edit, of: run) == .saved)
            let stored = try #require(server.accounts["a"]?.runs.first)
            #expect(stored.title == "Evening" && stored.load == 61 && model.run(id: run.id) == stored)
            let bases = try sent(server, "PATCH /runs/alpha-run").map(\.baseChangeSeq)
            #expect(bases == [1, 2])
        }
    }

    @Test func anotherFieldOfAnotherDeviceStays() async throws {
        try await withRun { model, server, run in
            try change(server) { $0.note = "Windy" }
            var edit = RunEdit(run)
            edit.title = "Evening"
            #expect(await model.save(edit, of: run) == .saved)
            let stored = try #require(server.accounts["a"]?.runs.first)
            #expect(stored.title == "Evening" && stored.note == "Windy")
        }
    }

    @Test func theSameFieldKeepsTheTextOfTheRunnerAndASecondSaveWins() async throws {
        try await withRun { model, server, run in
            try change(server) { ($0.note, $0.effort) = ("Windy", 4) }
            var edit = RunEdit(run)
            (edit.note, edit.title) = ("Heavy legs", "Evening")
            let outcome = await model.save(edit, of: run)
            guard case let .changedElsewhere(newer) = outcome else { Issue.record("\(outcome)"); return }
            #expect(server.accounts["a"]?.runs.first?.note == "Windy" && model.run(id: run.id)?.note == "Windy")
            let next = edit.resolved(from: run, newer: newer)
            #expect(next.conflicts == [.note])
            #expect(next.edit.note == "Heavy legs" && next.edit.title == "Evening" && next.edit.effort == 4)
            #expect(await model.save(next.edit, of: next.opened) == .saved)
            let stored = try #require(server.accounts["a"]?.runs.first)
            #expect(stored.note == "Heavy legs" && stored.title == "Evening" && stored.effort == 4)
        }
    }

    @Test func theRaceMarkOfAnotherDeviceIsNotReplaced() async throws {
        try await withRun { model, server, run in
            try change(server) { $0.isRace = true }
            var edit = RunEdit(run)
            edit.title = "Parkrun"
            #expect(await model.save(edit, of: run) == .saved)
            #expect(server.accounts["a"]?.runs.first?.isRace == true && model.run(id: run.id)?.isRace == true)
        }
    }

    @Test func anEditWithALostAnswerIsNoConflict() async throws {
        try await withRun { model, server, run in
            var edit = RunEdit(run)
            edit.note = "Heavy legs"
            server.failures["PATCH /runs/alpha-run"] = .answerLost
            #expect(await model.save(edit, of: run) == .notSaved)
            server.failures = [:]
            #expect(await model.save(edit, of: run) == .saved)
            #expect(model.run(id: run.id)?.note == "Heavy legs" && server.accounts["a"]?.runs.first?.changeSeq == 2)
        }
    }

    @Test func aConflictAfterASignOutWritesNothing() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            let model = phone.model
            let run = try #require(model.run(id: "alpha-run"))
            try change(server) { $0.note = "Windy" }
            var edit = RunEdit(run)
            edit.note = "Heavy legs"
            server.hold("GET /runs/alpha-run")
            let save = Task { await model.save(edit, of: run) }
            try await server.holding("GET /runs/alpha-run")
            await phone.signIn(as: "b")
            server.release("GET /runs/alpha-run")
            #expect(await save.value == .notSaved)
            #expect(model.run(id: "alpha-run") == nil && model.errorMessage == nil)
        }
    }

    // MARK: New items

    @Test func aRouteWithALostAnswerIsStoredOneTime() async throws {
        try await withRun { model, server, _ in
            let route = try #require(model.routes.first)
            server.failures["POST /routes"] = .answerLost
            #expect(await model.saveVariant(of: route, outAndBack: false) == nil)
            await model.refresh()
            server.failures = [:]
            let saved = try #require(await model.saveVariant(of: route, outAndBack: false))
            #expect(server.accounts["a"]?.routes.count == 2 && model.routes.filter { $0.id == saved.id }.count == 1)
            let ids = try sent(server, "POST /routes").map(\.id)
            #expect(ids == [saved.id, saved.id])
        }
    }

    @Test func aRouteCanComeBackAfterItsDelete() async throws {
        try await withRun { model, server, _ in
            let route = try #require(model.routes.first)
            let first = try #require(await model.saveVariant(of: route, outAndBack: true))
            #expect(await model.deleteRoute(id: first.id))
            let second = try #require(await model.saveVariant(of: route, outAndBack: true))
            #expect(second.id != first.id && server.accounts["a"]?.routes.count == 2)
        }
    }

    @Test func aRouteThatAnotherDeviceDeletedGetsANewIdentifier() async throws {
        try await withRun { model, server, _ in
            let route = try #require(model.routes.first)
            server.failures["POST /routes"] = .answerLost
            #expect(await model.saveVariant(of: route, outAndBack: false) == nil)
            server.failures = [:]
            let stored = try #require(server.accounts["a"]?.routes.last)
            server.accounts["a"]?.routes.removeLast()
            server.accounts["a"]?.deletedRoutes.insert(stored.id)
            #expect(await model.saveVariant(of: route, outAndBack: false) == nil)
            #expect(await model.saveVariant(of: route, outAndBack: false) != nil)
        }
    }

    @Test func aShoeWithALostAnswerIsStoredOneTime() async throws {
        try await withRun { model, server, _ in
            server.failures["POST /shoes"] = .answerLost
            #expect(await model.addShoe(brand: "Brand", model: "Model", limitKm: 700) == false)
            await model.refresh()
            server.failures = [:]
            #expect(await model.addShoe(brand: "Brand", model: "Model", limitKm: 700))
            #expect(server.accounts["a"]?.shoes.count == 1 && model.shoes.count == 1)
            #expect(await model.addShoe(brand: "Brand", model: "Model", limitKm: 700))
            #expect(model.shoes.count == 2)
        }
    }

    // MARK: Values that the runner took back

    @Test func aValueTakenBackAfterALostAnswerLeavesTheServer() async throws {
        try await withRun { model, server, run in
            var edit = RunEdit(run)
            edit.effort = 5
            server.failures["PATCH /runs/alpha-run"] = .answerLost
            #expect(await model.save(edit, of: run) == .notSaved)
            server.failures = [:]
            edit.effort = nil
            #expect(await model.save(edit, of: run) == .saved)
            let stored = try #require(server.accounts["a"]?.runs.first)
            #expect(stored.effort == nil && model.run(id: run.id)?.effort == nil)
        }
    }

    @Test func aLostAnswerDoesNotHideTheChangeOfAnotherDevice() async throws {
        try await withRun { model, server, run in
            var edit = RunEdit(run)
            edit.effort = 5
            server.failures["PATCH /runs/alpha-run"] = .answerLost
            #expect(await model.save(edit, of: run) == .notSaved)
            server.failures = [:]
            try change(server) { $0.effort = 2 }
            edit.effort = 4
            let newer = try #require(server.accounts["a"]?.runs.first)
            #expect(await model.save(edit, of: run) == .changedElsewhere(newer))
            #expect(server.accounts["a"]?.runs.first?.effort == 2)
        }
    }

    @Test func aSaveOfTheSettingsSendsOnlyTheChanges() async throws {
        try await withRun { model, server, _ in
            var changed = model.settings
            changed.powerDisplay = .percentCp
            server.failures["PATCH /settings"] = .answerLost
            #expect(await model.saveSettings(changed) == false)
            server.failures = [:]
            let first = try fields(server)
            #expect(first == ["baseChangeSeq", "powerDisplay"])
            let count = server.count("PATCH /settings")
            // The server can have the change, so the earlier value is sent too. It goes again after the read of the newer number.
            #expect(await model.saveSettings(model.settings))
            let second = try fields(server)
            #expect(second == ["baseChangeSeq", "powerDisplay"])
            #expect(await model.saveSettings(model.settings))
            #expect(server.count("PATCH /settings") == count + 2 && server.accounts["a"]?.settings.powerDisplay == .watts)
        }
    }

    private func fields(_ server: FakeServer) throws -> [String] {
        let body = try #require(server.requests.last { $0.key == "PATCH /settings" }?.body)
        return try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any]).keys.sorted()
    }

    // MARK: Planned runs

    @Test func aChosenDayOrRouteDoesNotReplaceTheOneOfAnotherDevice() async throws {
        try await withRun { model, server, _ in
            let opened = try #require(model.scheduledRun(id: "alpha-wed"))
            server.accounts["a"]?.scheduled[0].date = "2026-12-24"
            server.accounts["a"]?.scheduled[0].revision = 2
            await model.refresh()
            let current = try #require(model.scheduledRun(id: "alpha-wed"))
            #expect(await model.change(current, openedAs: opened, date: "2026-12-26", routeId: current.routeId, closing: UUID()) == false)
            #expect(model.planBanner == .conflict && server.accounts["a"]?.scheduled[0].date == "2026-12-24")
            // The day of the other device stays with a new route.
            #expect(await model.change(current, openedAs: opened, date: current.date, routeId: nil, closing: UUID()))
            #expect(server.accounts["a"]?.scheduled[0].date == "2026-12-24" && server.accounts["a"]?.scheduled[0].routeId == nil)
        }
    }

    @Test func aPickedWorkoutDoesNotReplaceTheOneOfAnotherDevice() async throws {
        try await withRun { model, server, _ in
            let opened = try #require(model.scheduledRun(id: "alpha-wed"))
            let other = WorkoutSource.template(templateId: "easy", values: ["minutes": 30])
            server.accounts["a"]?.scheduled[0].source = other
            server.accounts["a"]?.scheduled[0].revision = 2
            await model.refresh()
            let current = try #require(model.scheduledRun(id: "alpha-wed"))
            let pick = PlanPick(sheet: UUID(), date: current.date, source: Sample.long)
            #expect(await model.plan(pick, replacing: current, openedAs: opened) == false)
            #expect(model.planBanner == .conflict && server.accounts["a"]?.scheduled[0].source == other)
            #expect(await model.plan(pick, replacing: current, openedAs: current))
            #expect(server.accounts["a"]?.scheduled[0].source == Sample.long)
        }
    }

    @Test func aRouteDeletedAfterALostAnswerCanBeSavedAgain() async throws {
        try await withRun { model, server, _ in
            let route = try #require(model.routes.first)
            server.failures["POST /routes"] = .answerLost
            #expect(await model.saveVariant(of: route, outAndBack: false) == nil)
            server.failures = [:]
            await model.refresh()
            let stored = try #require(model.routes.last)
            #expect(await model.deleteRoute(id: stored.id))
            let again = try #require(await model.saveVariant(of: route, outAndBack: false))
            #expect(again.id != stored.id && server.accounts["a"]?.routes.count == 2)
        }
    }
}
