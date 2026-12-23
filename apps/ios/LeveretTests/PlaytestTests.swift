import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The states of today, the new routes, the end of a goal, and the unit of the powers.
@MainActor
@Suite struct PlaytestTests {
    @Test func aFreeRunLeavesThePlannedRunOpen() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            var free = Sample.run(id: "free", title: "Free run")
            free.localDate = Sample.today
            server.accounts["a"]?.runs.append(free)
            server.accounts["a"]?.scheduled.append(Sample.planned("today", on: Sample.today, name: "Today easy"))
            await phone.signIn(as: "a")
            #expect(model.todayState == .planned && model.nextRun?.id == "today")

            server.accounts["a"]?.scheduled.removeAll { $0.id == "today" }
            await model.refresh()
            #expect(model.todayState == .recorded)
            #expect(model.nextRun?.id == "alpha-wed")

            server.accounts["a"]?.runs.removeAll { $0.id == "free" }
            await model.refresh()
            #expect(model.todayState == .open)
        }
    }

    @Test func onlyTheLinkOfTheServerMakesTodayDone() async throws {
        try await withPhone { phone, server in
            var linked = Sample.planned("today", on: Sample.today, name: "Today easy")
            (linked.status, linked.runId) = (.done, "alpha-run")
            server.accounts["a"]?.scheduled.append(linked)
            await phone.signIn(as: "a")
            #expect(phone.model.todayState == .done)
        }
    }

    @Test func aNewRouteHasItsOwnNameAndASecondTapMakesNoCopy() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let route = try #require(model.routes.first)
            server.hold("POST /routes")
            let first = Task { await model.saveVariant(of: route, outAndBack: false) }
            try await server.holding("POST /routes")
            #expect(model.isSavingRoute)
            #expect(await model.saveVariant(of: route, outAndBack: false) == nil)
            server.release("POST /routes")
            #expect(await first.value?.name == "Alpha route reversed")
            #expect(server.accounts["a"]?.routes.count == 2)
            #expect(await model.saveVariant(of: route, outAndBack: false)?.name == "Alpha route reversed 2")
            #expect(await model.saveVariant(of: route, outAndBack: true)?.name == "Alpha route out and back")
        }
    }

    @Test(arguments: [false, true])
    func theEndOfAGoalKeepsOrRemovesTheRunsOfThePlan(removes: Bool) async throws {
        try await withPhone { phone, server in
            var account = Sample.racer("Alpha")
            // The generation made these runs. The runner changed the locked one, and the last one is after the shown weeks.
            account.scheduled += [("plan-old", "2026-12-20", false), ("plan-locked", "2026-12-27", true), ("plan-far", "2027-02-10", false)].map { id, date, locked in
                var run = Sample.planned(id, on: date, name: id)
                (run.origin, run.locked) = (.plan, locked)
                return run
            }
            account.scheduled += account.generated
            server.accounts["a"] = account
            await phone.signIn(as: "a")
            let model = phone.model
            #expect(await model.deleteGoal(from: model.trainingPlan, andRuns: removes) == .saved)
            #expect(model.trainingPlan?.goalRace == nil && server.accounts["a"]?.plan?.goalRace == nil)
            let left = Set((server.accounts["a"]?.scheduled ?? []).map(\.id))
            let kept: Set = ["alpha-wed", "alpha-fri", "plan-old", "plan-locked"]
            #expect(left == (removes ? kept : kept.union(["plan-far", "plan-2026-12-26", "plan-2026-12-28"])))
            #expect(model.schedule?.runs.contains { $0.id == "plan-2026-12-26" } == !removes)
        }
    }

    /// The goal goes last, so the choice in the goal sheet stays until all of it is done.
    @Test(arguments: ["POST /scheduled-runs/batch", "PUT /plan"])
    func aGoalStaysUntilItsRunsAreGone(failing: String) async throws {
        try await withPhone { phone, server in
            var account = Sample.racer("Alpha")
            account.scheduled += account.generated
            server.accounts["a"] = account
            await phone.signIn(as: "a")
            let model = phone.model
            let opened = model.trainingPlan
            server.failures[failing] = .status(500)
            let outcome = await model.deleteGoal(from: opened, andRuns: true)
            let isFirstStep = failing != "PUT /plan"
            guard case let .notSaved(reason) = outcome else { return #expect(outcome == .notSaved("")) }
            #expect(reason.hasPrefix(isFirstStep ? "Planned runs not removed" : "Planned runs removed. Goal not deleted"))
            #expect(model.trainingPlan?.goalRace != nil && server.accounts["a"]?.plan?.goalRace != nil)
            #expect(server.accounts["a"]?.scheduled.contains { $0.origin == .plan } == isFirstStep)

            server.failures = [:]
            #expect(await model.deleteGoal(from: opened, andRuns: true) == .saved)
            #expect(model.trainingPlan?.goalRace == nil && server.accounts["a"]?.plan?.goalRace == nil)
            #expect(server.accounts["a"]?.scheduled.contains { $0.origin == .plan } == false)
        }
    }

    @Test func aGoalOfAnotherDeviceKeepsItsRuns() async throws {
        try await withPhone { phone, server in
            var account = Sample.racer("Alpha")
            account.scheduled += account.generated
            server.accounts["a"] = account
            await phone.signIn(as: "a")
            let model = phone.model
            let opened = model.trainingPlan
            server.accounts["a"]?.plan?.goalRace?.name = "Other race"
            server.accounts["a"]?.plan?.revision = 2
            server.accounts["a"]?.plan?.changeSeq = 2
            guard case let .changedElsewhere(newer) = await model.deleteGoal(from: opened, andRuns: true) else {
                Issue.record("The goal of the other device is gone")
                return
            }
            #expect(newer?.goalRace?.name == "Other race")
            #expect(server.accounts["a"]?.scheduled.contains { $0.origin == .plan } == true)
            // The runner now saw the newer goal.
            #expect(await model.deleteGoal(from: newer, andRuns: true) == .saved)
            #expect(server.accounts["a"]?.scheduled.contains { $0.origin == .plan } == false)
        }
    }

    @Test func aPowerShowsInPercentOfTheCriticalPowerOfItsDay() {
        let watts = PowerScale(.watts, cpWatts: 250)
        #expect(watts.text(watts.number(285)) == "285 W")
        let percent = PowerScale(.percentCp, cpWatts: 250)
        #expect(percent.unit == "% CP")
        #expect(percent.text(percent.range(245, 255)) == "98-102% CP")
        // A run without a critical power shows watts.
        for missing in [nil, 0] as [Double?] { #expect(PowerScale(.percentCp, cpWatts: missing) == .watts) }
    }

    @Test func aRunUsesItsOwnCriticalPowerAndThePlanTheOneInUse() async throws {
        try await withPhone { phone, server in
            server.accounts["a"]?.settings.powerDisplay = .percentCp
            server.accounts["a"]?.runs[0].cpWatts = 250
            server.accounts["a"]?.runs.append(Sample.run(id: "old", title: "Old run"))
            await phone.signIn(as: "a")
            let model = phone.model
            #expect(model.run(id: "alpha-run").map(model.powerScale) == .percent(ofCp: 250))
            #expect(model.run(id: "old").map(model.powerScale) == .watts)
            #expect(model.planPowerScale == .percent(ofCp: 280))
            #expect(PreparedStepTarget.power(minWatts: 280, maxWatts: 294).text(unit: .km, power: model.planPowerScale) == "100-105% CP")
        }
    }
}
