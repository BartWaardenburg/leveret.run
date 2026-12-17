import Foundation

/// One reading of the pod: speed, distance and power.
public struct PodReading: Hashable, Sendable {
    public var speedMps: Double?
    public var distanceM: Double?
    public var powerW: Double?

    public init(speedMps: Double?, distanceM: Double?, powerW: Double?) {
        self.speedMps = speedMps
        self.distanceM = distanceM
        self.powerW = powerW
    }
}

/// The calibration factor of the foot pod.
///
/// The watch multiplies the speed and the distance of the pod with the factor, so the pace follows too.
/// The factor never changes the power: the pod measures power from force, not from distance.
/// A run takes the factor at its start and keeps it to the end.
public struct CalibrationFactor: Hashable, Sendable {
    /// The lowest factor that the runner can set.
    public static let minimum = 0.8
    /// The highest factor that the runner can set.
    public static let maximum = 1.2
    /// The change of one press of a button or one detent of the Digital Crown.
    public static let step = 0.001
    /// The factor of a pod that the runner did not calibrate.
    public static let neutral = 1.0
    /// The factor of a pod that the runner did not calibrate.
    public static let standard = CalibrationFactor(neutral)

    /// The factor, from ``minimum`` to ``maximum``, rounded to 3 decimals.
    public let value: Double

    /// Creates a factor. A value out of the range goes to the nearest end, and a value that is not finite gives ``neutral``.
    public init(_ value: Double) {
        self.value = Self.clamp(value)
    }

    /// Returns `value` in the range ``minimum`` to ``maximum``, rounded to 3 decimals.
    ///
    /// A value that is not finite gives ``neutral``.
    public static func clamp(_ value: Double) -> Double {
        guard value.isFinite else { return neutral }
        let bounded = min(max(value, minimum), maximum)
        return (bounded * 1000).rounded() / 1000
    }

    /// The factor after `steps` steps of ``step``. A negative number of steps lowers the factor.
    public func stepped(by steps: Int) -> CalibrationFactor {
        CalibrationFactor(value + Double(steps) * Self.step)
    }

    /// The factor as text with 3 decimals, such as `1.012`.
    public var text: String { String(format: "%.3f", value) }

    /// The factor that makes the pod give `knownKm` on a course where it gave `podKm` with this factor.
    ///
    /// Returns `nil` when a distance is not a positive finite number, or when the new factor is out of the range.
    /// A factor out of the range points to a wrong distance, so the watch does not suggest the nearest end.
    /// The check uses the factor rounded to 3 decimals, so a factor such as `4.86 / 4.05` gives ``maximum``.
    public func suggestedFactor(knownKm: Double, podKm: Double) -> Double? {
        guard knownKm.isFinite, podKm.isFinite, knownKm > 0, podKm > 0 else { return nil }
        let suggested = (value * knownKm / podKm * 1000).rounded() / 1000
        guard suggested >= Self.minimum, suggested <= Self.maximum else { return nil }
        return suggested
    }

    /// The calibrated distance of a pod distance in meters.
    public func scaledDistance(_ meters: Double) -> Double {
        meters * value
    }

    /// The calibrated speed of a pod speed in meters per second.
    public func scaledSpeed(_ metersPerSecond: Double) -> Double {
        metersPerSecond * value
    }

    /// The calibrated reading: the speed and the distance change, the power stays.
    public func apply(to reading: PodReading) -> PodReading {
        PodReading(
            speedMps: reading.speedMps.map(scaledSpeed),
            distanceM: reading.distanceM.map(scaledDistance),
            powerW: reading.powerW
        )
    }
}
