import Foundation

/// The battery of the watch during a run, and what the live screen and the controls page show for it.
public struct WatchBatteryStatus: Hashable, Sendable {
    /// At this level or lower, the live screen shows the battery chip.
    public static let chipPercent = 20
    /// At this level or lower, the controls page highlights the finish button.
    public static let saveNowPercent = 10

    /// The battery level in percent, or `nil` when the watch does not know it.
    public let percent: Int?
    /// `true` when Low Power Mode is on. The always-on display is then off.
    public let lowPowerMode: Bool

    /// Creates a status from the battery level of the watch, from 0 to 1.
    ///
    /// A negative level means that the watch does not know the level, for example when battery monitoring is off.
    public init(level: Double, lowPowerMode: Bool) {
        if level.isFinite, level >= 0 {
            percent = Int((min(level, 1) * 100).rounded())
        } else {
            percent = nil
        }
        self.lowPowerMode = lowPowerMode
    }

    /// `true` when the live screen shows the battery chip.
    public var showsChip: Bool { percent.map { $0 <= Self.chipPercent } ?? false }

    /// `true` when the controls page highlights the finish button, so the runner can save the run in time.
    public var offersSaveNow: Bool { percent.map { $0 <= Self.saveNowPercent } ?? false }

    /// The battery chip, such as `Watch 15%`, or `nil` above ``chipPercent``.
    public var chipText: String? {
        guard showsChip, let percent else { return nil }
        return "Watch \(percent)%"
    }

    /// The Low Power line, or `nil` when Low Power Mode is off.
    public var lowPowerText: String? {
        lowPowerMode ? "Low Power, AOD off" : nil
    }
}
