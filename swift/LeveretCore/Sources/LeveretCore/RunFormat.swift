import Foundation

/// The distance unit of the readouts.
public enum DistanceUnitChoice: String, Codable, Hashable, Sendable, CaseIterable {
    case km
    case mi

    /// The meters in one unit.
    public var meters: Double {
        switch self {
        case .km: 1000
        case .mi: 1609.344
        }
    }
}

/// Text for the numbers of a run. Every function uses tabular-friendly ASCII digits and no locale grouping.
public enum RunFormat {
    /// The greatest magnitude that this type formats. A larger number does not fit an integer, and it shows as `-`.
    static let greatestValue = 1e15

    /// Returns the distance in `unit` with `digits` decimals, without the unit, for example `12.4`.
    public static func distance(meters: Double, unit: DistanceUnitChoice = .km, digits: Int = 1) -> String {
        guard meters.isFinite else { return "-" }
        return fixed(meters / unit.meters, digits: digits)
    }

    /// Returns a duration as `m:ss` below one hour and `h:mm:ss` from one hour, for example `38:05` or `1:24:05`.
    public static func duration(seconds: Double) -> String {
        guard seconds >= 0, seconds <= greatestValue else { return "-" }
        let total = Int(seconds.rounded())
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let secs = total % 60
        if hours > 0 {
            return "\(hours):\(pad(minutes)):\(pad(secs))"
        }
        return "\(minutes):\(pad(secs))"
    }

    /// Returns a total time as hours and minutes, for example `2h 06m`, or minutes alone below one hour, such as `48m`.
    public static func hoursMinutes(seconds: Double) -> String {
        guard seconds >= 0, seconds <= greatestValue else { return "-" }
        let minutes = Int((seconds / 60).rounded())
        if minutes < 60 { return "\(minutes)m" }
        return "\(minutes / 60)h \(pad(minutes % 60))m"
    }

    /// Returns a pace as `m:ss` per unit, for example `4:05`. Returns `-` for a pace that is not positive.
    public static func pace(secondsPerKm: Double, unit: DistanceUnitChoice = .km) -> String {
        guard secondsPerKm.isFinite, secondsPerKm > 0 else { return "-" }
        return duration(seconds: secondsPerKm * unit.meters / 1000)
    }

    /// Returns the pace in seconds per kilometer for a distance and a time, or `nil` for a distance that is not positive.
    public static func secondsPerKm(meters: Double, seconds: Double) -> Double? {
        guard meters > 0, seconds > 0 else { return nil }
        return seconds / (meters / 1000)
    }

    /// The speed in meters per second at and under which a runner stands still and has no pace.
    private static let standstillMps = 0.5

    /// Returns the pace of a run, a step or a lap in seconds per kilometer: the time over the distance, as the watch counts it.
    ///
    /// The time of a watch run has no pauses. The mean of the speed samples gives another number, because each sample is
    /// an estimate of the sensor, so `meanSpeedMps` counts only when the distance or the time is missing. `averagePace`
    /// in `apps/web/src/app/format.ts` uses the same rule.
    public static func averagePace(meters: Double, seconds: Double, meanSpeedMps: Double?) -> Double? {
        let speed = meters > 0 && seconds > 0 ? meters / seconds : meanSpeedMps
        guard let speed, speed.isFinite, speed > standstillMps else { return nil }
        return 1000 / speed
    }

    /// Returns a signed time difference, for example `+0:42` or `-1:05`.
    public static func signedDuration(seconds: Double) -> String {
        guard seconds.isFinite else { return "-" }
        let sign = seconds < 0 ? "\u{2212}" : "+"
        return sign + duration(seconds: abs(seconds))
    }

    /// Returns the signed change between two times, or `0:00` for equal times.
    ///
    /// It rounds both times first, so the change always agrees with the two times next to it.
    public static func durationChange(from: Double, to: Double) -> String {
        guard from.isFinite, to.isFinite else { return "-" }
        let change = to.rounded() - from.rounded()
        return change == 0 ? duration(seconds: 0) : signedDuration(seconds: change)
    }

    /// Returns `value` as the nearest whole number, for example `150` for 149.8.
    public static func whole(_ value: Double) -> String {
        fixed(value, digits: 0)
    }

    /// Returns `value` with exactly `digits` decimals and a dot as the separator, or `-` for a value that is not
    /// finite or too large to show.
    ///
    /// A half goes away from zero, as `toFixed` of the web does it, so both show the same number.
    public static func fixed(_ value: Double, digits: Int) -> String {
        let places = max(0, digits)
        let factor = pow(10, Double(places))
        guard abs(value) * factor <= greatestValue else { return "-" }
        let scaled = nearest(abs(value), times: factor)
        let sign = value < 0 && scaled != 0 ? "-" : ""
        guard places > 0 else { return sign + String(scaled) }
        let whole = scaled / Int64(factor)
        let fraction = String(scaled % Int64(factor))
        let padded = String(repeating: "0", count: places - fraction.count) + fraction
        return "\(sign)\(whole).\(padded)"
    }

    /// Returns `value` for the screen, with a true minus sign.
    ///
    /// Use ``fixed(_:digits:)`` for data such as GPX, because a parser needs the ASCII minus sign.
    public static func shown(_ value: Double, digits: Int) -> String {
        fixed(value, digits: digits).replacingOccurrences(of: "-", with: "\u{2212}")
    }

    /// Returns a grade with its sign and one decimal, for example `+2.1%`. A grade that rounds to zero has no sign.
    public static func grade(_ percent: Double) -> String {
        let text = shown(percent, digits: 1)
        return (percent > 0 && text != "0.0" && text != "-" ? "+" : "") + text + "%"
    }

    /// Returns the whole number that is nearest to `value * factor`, from the exact product.
    ///
    /// The product in a `Double` rounds 1.45 * 10 up to 14.5, but the stored value is below 1.45.
    private static func nearest(_ value: Double, times factor: Double) -> Int64 {
        let below = (value * factor).rounded(.down)
        let pastHalf = (-(below + 0.5)).addingProduct(value, factor)
        return Int64(below) + (pastHalf >= 0 ? 1 : 0)
    }

    private static func pad(_ value: Int) -> String {
        value < 10 ? "0\(value)" : "\(value)"
    }
}
