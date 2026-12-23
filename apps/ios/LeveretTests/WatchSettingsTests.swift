import Foundation
import LeveretCore
import Testing

@MainActor
@Suite struct WatchSettingsTests {
    private func settings(cp: Double) -> WatchAccountSettings {
        WatchAccountSettings(
            changeSeq: 4, distanceUnit: .km, powerDisplay: "watts", powerSmoothingSec: 10, autoPauseEasy: true, cpWatts: cp
        )
    }

    /// The fitted critical power changes without an edit of the settings, so both contexts have one sequence number.
    @Test func aNewCriticalPowerWithTheSameSequenceReachesTheWatch() throws {
        let name = "watch-settings-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { UserDefaults.standard.removePersistentDomain(forName: name) }
        let store = WatchSettingsStore(defaults: defaults)
        store.applyAccount(settings(cp: 281), generatedAtMs: 1000)
        store.applyAccount(settings(cp: 283), generatedAtMs: 2000)
        #expect(store.account?.cpWatts == 283)
        store.applyAccount(settings(cp: 281), generatedAtMs: 1500)
        #expect(store.account?.cpWatts == 283)

        // The order also holds after a restart of the watch app.
        let restarted = WatchSettingsStore(defaults: defaults)
        #expect(restarted.account?.cpWatts == 283)
        restarted.applyAccount(settings(cp: 281), generatedAtMs: 1500)
        #expect(restarted.account?.cpWatts == 283)
    }

    private func withDefaults(_ body: (UserDefaults) throws -> Void) throws {
        let name = "watch-settings-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { UserDefaults.standard.removePersistentDomain(forName: name) }
        try body(defaults)
    }

    @Test func aNewWatchHasNoGoal() throws {
        try withDefaults { defaults in
            #expect(WatchSettingsStore(defaults: defaults).race.goal.goalSec == nil)
        }
    }

    /// An older build stored 1:45:00 for a runner who set no goal, so that value is not a goal. Another time is a choice.
    @Test(arguments: [(6300.0, nil), (5700.0, 5700.0)] as [(Double, Double?)])
    func theGoalOfAnOlderBuildStaysOnlyWhenTheRunnerSetIt(stored: Double, goal: Double?) throws {
        try withDefaults { defaults in
            defaults.set(Data(#"{"goalSec":\#(stored),"powerCapW":290}"#.utf8), forKey: "run.leveret.watch.race")
            let store = WatchSettingsStore(defaults: defaults)
            #expect(store.race.goal.goalSec == goal && store.race.powerCapW == 290)
        }
    }

    @Test func theDocumentGivesTheGoalAndTheUnitsAlsoAfterARestart() throws {
        try withDefaults { defaults in
            let store = WatchSettingsStore(defaults: defaults)
            store.follow(owner: "a")
            store.applyDocument(WatchDocumentValues(displaySeq: 3, distanceUnit: .mi, powerDisplay: "watts", halfMarathonGoalSec: 5400))
            let restarted = WatchSettingsStore(defaults: defaults)
            #expect(restarted.race.goal.goalSec == 5400 && restarted.display.unit == .mi)
        }
    }

    /// The settings of one account never show for another account.
    @Test func anotherAccountStartsWithoutTheSettingsOfTheFirst() throws {
        try withDefaults { defaults in
            let store = WatchSettingsStore(defaults: defaults)
            store.applyDocument(WatchDocumentValues(displaySeq: 3, distanceUnit: .mi, halfMarathonGoalSec: 5400))
            store.follow(owner: "a")
            #expect(store.display.unit == .mi && store.race.goal.goalSec == 5400)
            store.follow(owner: "b")
            #expect(store.display.unit == .km && store.race.goal.goalSec == nil)
        }
    }

    /// The goal and the power cap that a runner set on the watch belong to that runner.
    @Test func anotherAccountStartsWithoutTheGoalThatTheFirstRunnerSet() throws {
        try withDefaults { defaults in
            let store = WatchSettingsStore(defaults: defaults)
            store.follow(owner: "a")
            store.race.choice.choose(5700)
            store.race.powerCapW = 280
            store.follow(owner: "b")
            #expect(store.race.goal.goalSec == nil && store.race.powerCapW == nil)
            #expect(WatchSettingsStore(defaults: defaults).race.goal.goalSec == nil)
        }
    }
}
