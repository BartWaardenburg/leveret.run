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
}
