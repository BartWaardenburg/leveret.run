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
    /// The share of the work time in the target, from 0 to 1, with the rule of ``StepScore``. Each step counts the
    /// readings of its own measure: power, heart rate or pace.
    /// `nil` when no step counts.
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
        let scores = recording.header.stepEvents.map { event in
            let target = PreparedStepTarget(event.target)
            let rows = samples.elapsedSec.indices.filter {
                samples.elapsedSec[$0] >= event.startedAtSec && samples.elapsedSec[$0] < event.endedAtSec
            }
            return StepScore(
                isRep: event.kind == .work && event.isLap != true,
                durationSec: event.endedAtSec - event.startedAtSec,
                inTargetPct: target.measure.flatMap { measure in
                    target.inTargetPct(of: rows.compactMap { reading(measure, at: $0, in: samples) })
                }
            )
        }
        return RunTotals(
            distanceM: distance,
            movingSec: moving,
            averagePaceSecPerKm: distance >= 10 ? moving / distance * 1000 : nil,
            averagePowerW: average(samples.powerW),
            averageHeartRateBpm: average(samples.heartRateBpm),
            averageCadenceSpm: average(samples.cadenceSpm),
            inTargetShare: StepScore.share(of: scores)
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
        // The recording holds the speed in millimeters per second.
        let speed = (value * 1000).rounded() / 1000
        return speed > 0 ? 1000 / speed : nil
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
    /// The target of a step event of a recording.
    public init(_ target: RecordingStepTarget) {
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
