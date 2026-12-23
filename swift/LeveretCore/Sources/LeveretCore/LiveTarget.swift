import Foundation

/// The value that the target of a step is about. It is the main number of the live screen.
public enum StepMeasure: Hashable, Sendable {
    case power
    case heartRate
    case pace
}

extension PreparedStepTarget {
    /// The value that the target is about, or `nil` for a step without a target.
    public var measure: StepMeasure? {
        switch self {
        case .power: return .power
        case .heartRate: return .heartRate
        case .pace: return .pace
        case .none: return nil
        }
    }

    /// The lowest and the highest value of the target in watts, beats per minute or seconds per kilometer.
    public var bounds: ClosedRange<Double>? {
        switch self {
        case let .power(low, high), let .heartRate(low, high), let .pace(low, high):
            guard low.isFinite, high.isFinite else { return nil }
            return min(low, high)...max(low, high)
        case .none:
            return nil
        }
    }

    /// The zone of `value`, in the unit of the target.
    ///
    /// ``TargetZoneStatus/over`` is always more effort. A pace of fewer seconds than the target is faster, so it is over.
    /// The watts and the beats count as the runner sees them: as whole numbers. So 300.4 W is in a target of 280 to
    /// 300 W, and the recording, which holds whole watts, gives the same zone.
    /// A missing reading gives ``TargetZoneStatus/none``.
    public func zone(of value: Double?) -> TargetZoneStatus {
        guard let bounds, let reading = value, reading.isFinite else { return .none }
        let value = measure == .pace ? reading : reading.rounded()
        if bounds.contains(value) { return .inTarget }
        let isAbove = value > bounds.upperBound
        return isAbove == (measure != .pace) ? .over : .under
    }

    /// The share of `values` in the target in percent, rounded to 0.1 as `computeInTargetPct` in
    /// `packages/ingest/src/RecordingCodec.ts` does, or `nil` without a target or a value.
    public func inTargetPct(of values: [Double]) -> Double? {
        let zones = values.map(zone(of:)).filter { $0 != .none }
        guard !zones.isEmpty else { return nil }
        let inside = zones.filter { $0 == .inTarget }.count
        return (Double(inside) / Double(zones.count) * 1000).rounded() / 10
    }

    /// The place of `value` on a bar from 0 to 1 with the target between 1/3 and 2/3, or `nil` without a reading.
    /// More effort is at the right.
    public func lanePosition(of value: Double?) -> Double? {
        guard let bounds, let value, value.isFinite else { return nil }
        let span = max(bounds.upperBound - bounds.lowerBound, 1)
        let fromLow = measure == .pace ? bounds.upperBound - value : value - bounds.lowerBound
        return min(max((fromLow + span) / (span * 3), 0), 1)
    }
}

/// The last reading of a sensor. An old reading does not count, so a lost sensor never shows a frozen number.
public struct SensorReading: Sendable {
    /// The age in seconds from which a reading of the pod does not count. The pod sends one per second.
    public static let podLimit = 3.0
    /// The age in seconds from which a reading of the watch does not count. The watch sends one each 5 seconds or so.
    public static let watchLimit = 15.0

    private let limit: Double
    private var last: (value: Double, time: Double)?

    /// Creates a sensor without a reading. A reading older than `limit` seconds does not count.
    public init(limit: Double) {
        self.limit = limit
    }

    /// Keeps `value` as the reading of `time`, in seconds.
    public mutating func add(_ value: Double, at time: Double) {
        guard value.isFinite else { return }
        last = (value, time)
    }

    /// The reading, or `nil` when it is too old at `time`.
    public func value(at time: Double) -> Double? {
        guard let last, time - last.time <= limit else { return nil }
        return last.value
    }
}
