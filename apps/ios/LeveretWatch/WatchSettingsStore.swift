import Foundation
import LeveretCore
import Observation

/// The race goal that the runner sets on the watch for the half marathon race mode.
struct RaceSettings: Codable, Hashable, Sendable {
    /// The goal finish time in seconds.
    var goalSec: Double
    /// The power cap in watts, or `nil` without a cap.
    var powerCapW: Double?

    /// The goal of a new watch: 1:45:00 without a power cap.
    static let standard = RaceSettings(goalSec: 6300, powerCapW: nil)

    /// The shortest and longest goal times that the runner can set, in seconds.
    static let goalRange: ClosedRange<Double> = 3600...14_400
    /// The lowest and highest power caps that the runner can set, in watts.
    static let powerCapRange: ClosedRange<Double> = 100...600

    var goal: RaceGoal {
        .halfMarathon(goalSec: goalSec, powerCapW: powerCapW)
    }
}

/// Keeps the run settings, the race goal and the paired pod of the watch in the user defaults.
///
/// The run settings hold the power source preference and the pod calibration factor.
///
/// A stored value that does not decode gives the standard settings, so a damaged value never blocks a run.
@MainActor
@Observable
final class WatchSettingsStore {
    private static let settingsKey = "run.leveret.watch.settings"
    private static let raceKey = "run.leveret.watch.race"
    private static let podKey = "run.leveret.watch.pairedPod"
    private static let accountKey = "run.leveret.watch.accountSettings"
    private static let accountTimeKey = "run.leveret.watch.accountSettingsTime"

    var settings: WatchRunSettings {
        didSet { Self.store(settings, key: Self.settingsKey, in: defaults) }
    }

    var race: RaceSettings {
        didSet { Self.store(race, key: Self.raceKey, in: defaults) }
    }

    /// The pod that the runner paired on the pairing screen, or `nil` without a pod.
    var pairedPod: PairedPod? {
        didSet {
            if let pairedPod {
                Self.store(pairedPod, key: Self.podKey, in: defaults)
            } else {
                defaults.removeObject(forKey: Self.podKey)
            }
        }
    }

    /// The account settings of the last context of the iPhone, or `nil`.
    ///
    /// The live screens do not read the distance unit, the power display or the critical power yet.
    var account: WatchAccountSettings? { applied.account }

    /// The settings of ``account`` with the time of their context.
    private var applied: WatchAppliedSettings {
        didSet {
            if let account = applied.account {
                Self.store(account, key: Self.accountKey, in: defaults)
                Self.store(applied.generatedAtMs, key: Self.accountTimeKey, in: defaults)
            } else {
                defaults.removeObject(forKey: Self.accountKey)
                defaults.removeObject(forKey: Self.accountTimeKey)
            }
        }
    }

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        settings = Self.load(WatchRunSettings.self, key: Self.settingsKey, from: defaults) ?? .standard
        race = Self.load(RaceSettings.self, key: Self.raceKey, from: defaults) ?? .standard
        pairedPod = Self.load(PairedPod.self, key: Self.podKey, from: defaults)
        applied = WatchAppliedSettings(
            account: Self.load(WatchAccountSettings.self, key: Self.accountKey, from: defaults),
            generatedAtMs: Self.load(Int64.self, key: Self.accountTimeKey, from: defaults) ?? 0
        )
    }

    /// Applies the account settings of a context of the iPhone, unless the context is older than the last one.
    ///
    /// The power smoothing sets the window of the live power. `autoPauseEasy` turns `.off` into `.easyRuns`,
    /// or `.easyRuns` into `.off`. The watch keeps `.always`. See ``WatchAppliedSettings`` for the order of two contexts.
    func applyAccount(_ incoming: WatchAccountSettings, generatedAtMs: Int64) {
        var next = applied
        guard let run = next.apply(incoming, generatedAtMs: generatedAtMs, to: settings) else { return }
        if run != settings { settings = run }
        applied = next
    }

    /// Forgets the account settings, for example after the watch loses its pairing.
    func clearAccount() {
        applied = WatchAppliedSettings()
    }

    private static func load<Value: Decodable>(_ type: Value.Type, key: String, from defaults: UserDefaults) -> Value? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    private static func store(_ value: some Encodable, key: String, in defaults: UserDefaults) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        defaults.set(data, forKey: key)
    }
}
