import Foundation

/// The totals of a finished run that the watch shows after the finish.
public struct RunTotals: Hashable, Sendable {
    public let distanceM: Double
    /// The moving seconds of the run: the last sample plus one second.
    public let movingSec: Double
    /// The average pace in seconds per kilometer, or `nil` under 10 meters.
    public let averagePaceSecPerKm: Double?
    public let averagePowerW: Double?
    public let averageHeartRateBpm: Double?
    public let averageCadenceSpm: Double?
    /// The share of the readings in steps with a target that were in the target, from 0 to 1. Each step counts the
    /// readings of its own measure: power, heart rate or pace.
    /// `nil` when the run has no step with a target or no reading in such a step.
    public let inTargetShare: Double?

    public init(
        distanceM: Double,
        movingSec: Double,
        averagePaceSecPerKm: Double?,
        averagePowerW: Double?,
        averageHeartRateBpm: Double?,
        averageCadenceSpm: Double?,
        inTargetShare: Double?
    ) {
        self.distanceM = distanceM
        self.movingSec = movingSec
        self.averagePaceSecPerKm = averagePaceSecPerKm
        self.averagePowerW = averagePowerW
        self.averageHeartRateBpm = averageHeartRateBpm
        self.averageCadenceSpm = averageCadenceSpm
        self.inTargetShare = inTargetShare
    }

    /// Computes the totals from the samples and the step events of `recording`.
    public static func of(_ recording: WatchRecording) -> RunTotals {
        let samples = recording.samples
        let distance = samples.distanceM.compactMap { $0 }.last ?? 0
        let moving = samples.elapsedSec.last.map { Double($0 + 1) } ?? 0
        var inTarget = 0
        var withReading = 0
        for event in recording.header.stepEvents {
            let target = PreparedStepTarget(event.target)
            guard let measure = target.measure else { continue }
            for (index, second) in samples.elapsedSec.enumerated()
                where second >= event.startedAtSec && second < event.endedAtSec {
                let zone = target.zone(of: reading(measure, at: index, in: samples))
                guard zone != .none else { continue }
                withReading += 1
                if zone == .inTarget { inTarget += 1 }
            }
        }
        return RunTotals(
            distanceM: distance,
            movingSec: moving,
            averagePaceSecPerKm: distance >= 10 ? moving / distance * 1000 : nil,
            averagePowerW: average(samples.powerW),
            averageHeartRateBpm: average(samples.heartRateBpm),
            averageCadenceSpm: average(samples.cadenceSpm),
            inTargetShare: withReading > 0 ? Double(inTarget) / Double(withReading) : nil
        )
    }

    private static func reading(_ measure: StepMeasure, at index: Int, in samples: RecordingSampleColumns) -> Double? {
        let column: [Double?]
        switch measure {
        case .power: column = samples.powerW
        case .heartRate: column = samples.heartRateBpm
        case .pace: column = samples.speedMps
        }
        guard column.indices.contains(index), let value = column[index] else { return nil }
        guard measure == .pace else { return value }
        return value > 0 ? 1000 / value : nil
    }

    private static func average(_ values: [Double?]) -> Double? {
        let readings = values.compactMap { $0 }
        guard !readings.isEmpty else { return nil }
        return readings.reduce(0, +) / Double(readings.count)
    }
}

extension WatchStepSummary {
    /// The pace of the step in seconds per kilometer, or `nil` under 10 meters.
    public var averagePaceSecPerKm: Double? {
        guard actualDistanceM >= 10 else { return nil }
        return Double(endedAtSec - startedAtSec) / actualDistanceM * 1000
    }

    /// The average of the value that the target is about, in the unit of the target. A step without a target gives its power.
    public var measuredAverage: Double? { average(of: target.measure ?? .power) }

    /// The average of the step in watts, beats per minute or seconds per kilometer, or `nil` without readings.
    public func average(of measure: StepMeasure) -> Double? {
        switch measure {
        case .power: return actualAvgPowerW
        case .heartRate: return actualAvgHrBpm
        case .pace: return averagePaceSecPerKm
        }
    }

    /// The zone of ``measuredAverage`` against the target, or ``TargetZoneStatus/none`` without a target or a reading.
    public var zone: TargetZoneStatus { target.zone(of: measuredAverage) }
}

extension PreparedStepTarget {
    init(_ target: RecordingStepTarget) {
        switch target {
        case let .power(minWatts, maxWatts):
            self = .power(minWatts: minWatts, maxWatts: maxWatts)
        case let .pace(minSecondsPerKilometer, maxSecondsPerKilometer):
            self = .pace(minSecondsPerKilometer: minSecondsPerKilometer, maxSecondsPerKilometer: maxSecondsPerKilometer)
        case let .heartRate(minBeatsPerMinute, maxBeatsPerMinute):
            self = .heartRate(minBeatsPerMinute: minBeatsPerMinute, maxBeatsPerMinute: maxBeatsPerMinute)
        case .none:
            self = .none
        }
    }
}
