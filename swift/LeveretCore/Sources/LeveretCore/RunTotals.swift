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
    /// The share of the power readings in steps with a power target that were in the target, from 0 to 1.
    /// `nil` when the run has no step with a power target or no reading in such a step.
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
            guard case let .power(minWatts, maxWatts) = event.target else { continue }
            for (index, second) in samples.elapsedSec.enumerated()
                where second >= event.startedAtSec && second < event.endedAtSec {
                guard samples.powerW.indices.contains(index), let power = samples.powerW[index] else { continue }
                withReading += 1
                if power >= minWatts && power <= maxWatts { inTarget += 1 }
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

    /// The zone of the average power against the power target, or ``TargetZoneStatus/none``
    /// for a step without a power target or without a power reading.
    public var powerZone: TargetZoneStatus {
        target.powerZone(actualAvgPowerW)
    }
}

extension PreparedStepTarget {
    /// The zone of `power` against a power target, or ``TargetZoneStatus/none`` for another target
    /// or a missing reading. The step state machine uses the same bounds for the raw power.
    public func powerZone(_ power: Double?) -> TargetZoneStatus {
        guard case let .power(minWatts, maxWatts) = self, let power, power.isFinite else { return .none }
        if power < minWatts { return .under }
        if power > maxWatts { return .over }
        return .inTarget
    }
}
