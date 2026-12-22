import Foundation

/// Distance and pace text in the unit that the runner chose.
///
/// Stored values stay in meters, kilometers and seconds per kilometer. Every phone screen makes its text here,
/// so one setting changes all of them.
extension DistanceUnitChoice {
    /// The unit after a distance, for example `km`.
    public var symbol: String { rawValue }

    /// The unit after a pace, for example `/km`.
    public var paceSymbol: String { "/\(rawValue)" }

    /// The name of a distance column, for example `Km`.
    public var columnName: String {
        switch self {
        case .km: "Km"
        case .mi: "Mi"
        }
    }

    /// The unit of a distance for VoiceOver.
    public var spokenName: String {
        switch self {
        case .km: "kilometers"
        case .mi: "miles"
        }
    }

    /// The unit of a pace for VoiceOver.
    public var spokenPace: String {
        switch self {
        case .km: "per kilometer"
        case .mi: "per mile"
        }
    }

    /// Returns a number of kilometers in this unit.
    public func value(km: Double) -> Double { km * 1000 / meters }

    /// Returns a number in this unit as kilometers, for a value that the runner typed.
    public func kilometers(from value: Double) -> Double { value * meters / 1000 }

    /// Returns a distance without its unit, for example `12.4`.
    public func number(km: Double, digits: Int = 1) -> String {
        RunFormat.distance(meters: km * 1000, unit: self, digits: digits)
    }

    /// Returns a distance with its unit, for example `12.4 km`.
    public func text(meters: Double, digits: Int = 1) -> String {
        "\(RunFormat.distance(meters: meters, unit: self, digits: digits)) \(symbol)"
    }

    /// Returns a pace with its unit, for example `4:05 /km`.
    public func paceText(secondsPerKm: Double) -> String {
        "\(RunFormat.pace(secondsPerKm: secondsPerKm, unit: self)) \(paceSymbol)"
    }

    /// Returns the length of a workout step. A step below 1000 m stays in meters, as on a track.
    public func stepLength(meters: Double) -> String {
        guard meters >= 1000 else { return "\(RunFormat.fixed(meters, digits: 0)) m" }
        let units = meters / self.meters
        let isWhole = abs(units - units.rounded()) < 0.005
        return text(meters: meters, digits: isWhole ? 0 : 1)
    }
}
