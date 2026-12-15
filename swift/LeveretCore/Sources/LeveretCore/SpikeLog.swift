import Foundation

/// One row of the log of the pod spike (ADR 0005, spikes 1, 3 and 4).
///
/// The watch writes one row each second. An empty cell means that the value is not known.
public struct SpikeLogRow: Hashable, Sendable {
    /// The column names of the log, in order.
    public static let header = "elapsed_s,pod_power_w,pod_cadence_spm,pod_speed_mps,heart_rate_bpm,watch_power_w,power_age_s,pod_state,battery_pct"

    /// The seconds from the start of the session.
    public var elapsed: Double
    /// The last power reading of the pod, in watts.
    public var podPower: Double?
    /// The last cadence reading of the pod, in steps per minute.
    public var podCadence: Double?
    /// The last speed reading of the pod, in meters per second.
    public var podSpeed: Double?
    /// The last heart rate of the watch, in beats per minute.
    public var heartRate: Double?
    /// The last running power of the watch, in watts.
    public var watchPower: Double?
    /// The seconds since the last power reading of the pod.
    public var powerAge: Double?
    /// The state of the pod connection, as one word without commas.
    public var podState: String
    /// The battery level of the watch, from 0 to 100.
    public var battery: Double?

    /// Creates a row.
    public init(
        elapsed: Double,
        podPower: Double? = nil,
        podCadence: Double? = nil,
        podSpeed: Double? = nil,
        heartRate: Double? = nil,
        watchPower: Double? = nil,
        powerAge: Double? = nil,
        podState: String,
        battery: Double? = nil
    ) {
        self.elapsed = elapsed
        self.podPower = podPower
        self.podCadence = podCadence
        self.podSpeed = podSpeed
        self.heartRate = heartRate
        self.watchPower = watchPower
        self.powerAge = powerAge
        self.podState = podState
        self.battery = battery
    }

    /// The row as one CSV line without a line break.
    public var csvLine: String {
        [
            Self.format(elapsed, digits: 1),
            Self.format(podPower, digits: 0),
            Self.format(podCadence, digits: 0),
            Self.format(podSpeed, digits: 2),
            Self.format(heartRate, digits: 0),
            Self.format(watchPower, digits: 0),
            Self.format(powerAge, digits: 1),
            podState.filter { $0 != "," && !$0.isNewline },
            Self.format(battery, digits: 0),
        ].joined(separator: ",")
    }

    /// The CSV line of a power gap: the word `gap`, the start, and the length in seconds.
    public static func gapLine(_ gap: PowerGap) -> String {
        "gap,\(format(gap.start, digits: 1)),\(format(gap.length, digits: 1))"
    }

    private static func format(_ value: Double?, digits: Int) -> String {
        guard let value, value.isFinite else { return "" }
        return String(format: "%.\(digits)f", locale: Locale(identifier: "en_US_POSIX"), value)
    }
}
