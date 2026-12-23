import Foundation
import LeveretCore
import Observation

/// The goal time and the power cap of the half marathon race mode.
struct RaceSettings: Codable, Hashable, Sendable {
    /// The goal finish time, of the account or set on the watch.
    var choice = RaceGoalChoice()
    /// The power cap in watts, or `nil` without a cap.
    var powerCapW: Double?

    /// The time that the goal screen starts from when no goal exists, in seconds. It is not a goal.
    static let firstGoalSec = 6300.0
    /// The shortest and longest goal times that the runner can set, in seconds.
    static let goalRange: ClosedRange<Double> = 3600...21_600
    /// The lowest and highest power caps that the runner can set, in watts.
    static let powerCapRange: ClosedRange<Double> = 100...600

    var goal: RaceGoal {
        .halfMarathon(goalSec: choice.goalSec, powerCapW: powerCapW)
    }
}

/// The race goal in the format of an older build. That build stored 1:45:00 also when the runner set no goal.
private struct OldRaceSettings: Codable {
    let goalSec: Double
    let powerCapW: Double?

    var settings: RaceSettings {
        RaceSettings(choice: RaceGoalChoice(chosenSec: goalSec == RaceSettings.firstGoalSec ? nil : goalSec), powerCapW: powerCapW)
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
    private static let raceKey = "run.leveret.watch.raceGoal"
    private static let oldRaceKey = "run.leveret.watch.race"
    private static let podKey = "run.leveret.watch.pairedPod"
    private static let accountKey = "run.leveret.watch.accountSettings"
    private static let accountTimeKey = "run.leveret.watch.accountSettingsTime"
    private static let documentKey = "run.leveret.watch.documentValues"
    private static let ownerKey = "run.leveret.watch.settingsOwner"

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

    /// The values of the last document of prepared runs, or `nil` before the first one.
    private(set) var document: WatchDocumentValues? {
        didSet {
            if let document {
                Self.store(document, key: Self.documentKey, in: defaults)
            } else {
                defaults.removeObject(forKey: Self.documentKey)
            }
        }
    }

    /// The account settings of the last context of the iPhone, or `nil`.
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
        race = Self.load(RaceSettings.self, key: Self.raceKey, from: defaults)
            ?? Self.load(OldRaceSettings.self, key: Self.oldRaceKey, from: defaults)?.settings
            ?? RaceSettings()
        document = Self.load(WatchDocumentValues.self, key: Self.documentKey, from: defaults)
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

    /// Applies the values of a new document of prepared runs.
    func applyDocument(_ values: WatchDocumentValues) {
        document = values
        race.choice.receive(accountSec: values.halfMarathonGoalSec)
    }

    /// The units of a run that records the power of `source`.
    func display(recording source: RecordingPowerSource) -> WatchDisplay {
        WatchDisplay(document: document, account: account, recording: source)
    }

    /// The units of the screens outside a run. They show no power.
    var display: WatchDisplay { display(recording: .watch) }

    /// Forgets the settings and the goal of the account when the watch goes to another account or leaves it.
    func follow(owner: String?) {
        let known = defaults.string(forKey: Self.ownerKey)
        guard owner != known else { return }
        // An older build stored no owner. Its settings belong to the account of the token.
        if known != nil || owner == nil { clearAccount() }
        defaults.set(owner, forKey: Self.ownerKey)
    }

    /// Forgets the settings of the account, and the goal and the power cap that its runner set on the watch.
    func clearAccount() {
        applied = WatchAppliedSettings()
        document = nil
        race = RaceSettings()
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
