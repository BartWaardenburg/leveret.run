import Foundation

/// One morning value of a recovery signal, such as sleep hours, resting heart rate or HRV.
public struct RecoverySample: Codable, Hashable, Sendable {
    /// The day as `yyyy-MM-dd`.
    public let date: String
    /// The value of the day, or `nil` when the source has no value for the day.
    public let value: Double?

    public init(date: String, value: Double?) {
        self.date = date
        self.value = value
    }
}

/// The personal band of one recovery signal over the last 30 days.
public struct RecoveryBand: Hashable, Sendable {
    /// The median of the valid days.
    public let median: Double
    /// The 10th percentile of the valid days.
    public let low: Double
    /// The 90th percentile of the valid days.
    public let high: Double
}

/// The context of one recovery signal: the last value, the count of valid days and the band.
public struct RecoveryContext: Hashable, Sendable {
    /// The last valid sample in the window, or `nil` without a valid day.
    public let latest: RecoverySample?
    /// The count of days in the window with a valid value.
    public let validDays: Int
    /// The band, or `nil` when the window has fewer than `RecoveryBaseline.minimumDays` valid days.
    public let band: RecoveryBand?
}

/// The 30-day baseline of a recovery signal.
///
/// The baseline only describes the values. It gives no verdict, no score and no advice.
/// A value is valid when it is finite and greater than zero.
public enum RecoveryBaseline {
    /// The days in the window, today included.
    public static let windowDays = 30
    /// The fewest valid days for a band. With fewer days the band is withheld.
    public static let minimumDays = 14

    /// Returns the context of `samples` in the 30 days that end on `endingOn`.
    ///
    /// A day with more than one sample keeps the last sample in the input order.
    public static func context(_ samples: [RecoverySample], endingOn: String) -> RecoveryContext {
        guard let end = IsoDay.epochDay(endingOn) else {
            return RecoveryContext(latest: nil, validDays: 0, band: nil)
        }
        let start = end - windowDays + 1
        var byDay: [Int: RecoverySample] = [:]
        for sample in samples {
            guard let day = IsoDay.epochDay(sample.date), day >= start, day <= end else { continue }
            guard let value = sample.value, value.isFinite, value > 0 else { continue }
            byDay[day] = sample
        }
        let ordered = byDay.keys.sorted()
        let values = ordered.compactMap { byDay[$0]?.value }
        let latest = ordered.last.flatMap { byDay[$0] }
        guard values.count >= minimumDays,
              let median = median(values),
              let low = percentile(values, 10),
              let high = percentile(values, 90)
        else {
            return RecoveryContext(latest: latest, validDays: values.count, band: nil)
        }
        return RecoveryContext(latest: latest, validDays: values.count, band: RecoveryBand(median: median, low: low, high: high))
    }

    /// Returns the median of `values`, or `nil` for an empty list.
    public static func median(_ values: [Double]) -> Double? {
        percentile(values, 50)
    }

    /// Returns the percentile `rank` (0 to 100) of `values` with linear interpolation between the closest ranks.
    ///
    /// The method matches the default of NumPy and of R (type 7). An empty list returns `nil`.
    public static func percentile(_ values: [Double], _ rank: Double) -> Double? {
        guard !values.isEmpty, rank.isFinite else { return nil }
        let sorted = values.sorted()
        let clamped = min(100, max(0, rank))
        let position = clamped / 100 * Double(sorted.count - 1)
        let lower = Int(position.rounded(.down))
        let upper = min(sorted.count - 1, lower + 1)
        let fraction = position - Double(lower)
        return sorted[lower] + (sorted[upper] - sorted[lower]) * fraction
    }
}
