import Foundation

/// The samples of a run that the summary of the run needs.
///
/// The samples have a constant interval. A column without samples is empty.
public struct RunSampleSet: Hashable, Sendable {
    public var elapsedSec: [Int]
    public var powerW: [Double?]
    public var heartRateBpm: [Double?]
    public var speedMps: [Double?]
    public var altitudeM: [Double?]
    public var distanceM: [Double?]

    public init(
        elapsedSec: [Int], powerW: [Double?] = [], heartRateBpm: [Double?] = [], speedMps: [Double?] = [],
        altitudeM: [Double?] = [], distanceM: [Double?] = []
    ) {
        self.elapsedSec = elapsedSec
        self.powerW = powerW
        self.heartRateBpm = heartRateBpm
        self.speedMps = speedMps
        self.altitudeM = altitudeM
        self.distanceM = distanceM
    }

    /// The seconds between two samples.
    var intervalSec: Int {
        guard elapsedSec.count > 1 else { return 1 }
        return max(1, elapsedSec[1] - elapsedSec[0])
    }
}

/// The summary values of a run, computed from its samples with the rules of `packages/models/src/Trim.ts`.
///
/// The server computes the summary of an account. The phone uses this type only for the demo, which has no server.
public enum RunTrimMetrics {
    /// The number of values in a run signature.
    public static let signatureCount = 64
    /// The fewest seconds with power and heart rate for the efficiency and the decoupling.
    public static let steadySeconds = 1200

    /// The mean of the valid values, or `nil` without one.
    public static func mean(_ values: [Double?]) -> Double? {
        let valid = values.compactMap { $0 }.filter(\.isFinite)
        return valid.isEmpty ? nil : valid.reduce(0, +) / Double(valid.count)
    }

    /// The load against the critical power `cp`: one hour at `cp` is 100.
    public static func load(_ samples: RunSampleSet, cp: Double) -> Double {
        guard cp > 0 else { return 0 }
        let squares = samples.powerW.compactMap { $0 }.filter { $0.isFinite && $0 >= 0 }.reduce(0) { $0 + ($1 / cp) * ($1 / cp) }
        return squares * Double(samples.intervalSec) / 3600 * 100
    }

    /// The sum of all rises of the altitude in meters, or `nil` without altitude.
    public static func elevationGain(_ samples: RunSampleSet) -> Double? {
        let altitudes = samples.altitudeM.compactMap { $0 }.filter(\.isFinite)
        guard !altitudes.isEmpty else { return nil }
        return zip(altitudes, altitudes.dropFirst()).reduce(0) { $0 + max(0, $1.1 - $1.0) }
    }

    /// The pace and the heart rate of the 64 equal parts of the run.
    public static func signature(_ samples: RunSampleSet) -> (paceSecPerKm: [Double?], heartRateBpm: [Double?]) {
        let paces = samples.speedMps.map { speed in speed.flatMap { $0 > 0.2 ? 1000 / $0 : nil } }
        return (buckets(paces), buckets(samples.heartRateBpm))
    }

    private static func buckets(_ values: [Double?]) -> [Double?] {
        (0..<signatureCount).map { index in
            guard !values.isEmpty else { return nil }
            let start = min(values.count - 1, index * values.count / signatureCount)
            let end = max(start + 1, (index + 1) * values.count / signatureCount)
            return mean(Array(values[start..<end]))
        }
    }

    /// The highest mean power over `durationSec`, or `nil` when the run is shorter.
    public static func bestPower(_ samples: RunSampleSet, durationSec: Int) -> Double? {
        let count = max(1, durationSec / samples.intervalSec)
        guard durationSec > 0, count <= samples.powerW.count else { return nil }
        let powers = samples.powerW.map { $0 ?? 0 }
        var sum = powers.prefix(count).reduce(0, +)
        var best = sum
        for index in count..<powers.count {
            sum += powers[index] - powers[index - count]
            best = max(best, sum)
        }
        return best / Double(count)
    }

    /// The fastest time over `meters` inside the run, or `nil` when the run is shorter.
    public static func fastestSeconds(_ samples: RunSampleSet, meters: Double) -> Double? {
        let points = zip(samples.elapsedSec, samples.distanceM).compactMap { second, distance in
            distance.map { (second: Double(second), meters: $0) }
        }
        var best: Double?
        var start = 0
        for end in points.indices {
            while start < end, points[end].meters - points[start + 1].meters >= meters { start += 1 }
            let covered = points[end].meters - points[start].meters
            guard covered >= meters, covered > 0 else { continue }
            let seconds = (points[end].second - points[start].second) * meters / covered
            best = min(best ?? seconds, seconds)
        }
        return best
    }

    /// The watts for each heart beat and the drift between both halves in percent, or `nil` below 20 minutes.
    public static func steadyEfficiency(_ samples: RunSampleSet) -> (wattsPerBpm: Double, decouplingPct: Double)? {
        let pairs = zip(samples.powerW, samples.heartRateBpm).compactMap { power, heart -> (power: Double, heart: Double)? in
            guard let power, let heart, power >= 0, heart > 0 else { return nil }
            return (power, heart)
        }
        guard pairs.count > 1, pairs.count * samples.intervalSec >= steadySeconds else { return nil }
        func efficiency(_ part: ArraySlice<(power: Double, heart: Double)>) -> Double {
            part.reduce(0) { $0 + $1.power } / part.reduce(0) { $0 + $1.heart }
        }
        let middle = pairs.count / 2
        let first = efficiency(pairs[..<middle])
        guard first > 0 else { return nil }
        return (efficiency(pairs[...]), (first - efficiency(pairs[middle...])) / first * 100)
    }
}

extension RunStepResult {
    /// Returns the step results of a trimmed run on the timeline of its kept samples.
    ///
    /// `GET /runs/:id` and `POST /runs/:id/trim` return the step results on the original timeline, but the samples
    /// of a trimmed run start again at zero. A step outside `trim` is left out. A step that `trim` cuts gets its
    /// values from `samples`, which are the kept samples. A whole step keeps the values of the server.
    public static func trimmed(_ results: [RunStepResult], to trim: RunTrimRange, samples: RunSampleSet) -> [RunStepResult] {
        results.compactMap { step in
            let start = max(step.startedAtSec, trim.startSec)
            let end = min(step.endedAtSec, trim.endSec)
            guard end > start else { return nil }
            var result = step
            result.startedAtSec = start - trim.startSec
            result.endedAtSec = end - trim.startSec
            guard start != step.startedAtSec || end != step.endedAtSec else { return result }

            let kept = samples.elapsedSec.indices.filter {
                samples.elapsedSec[$0] >= result.startedAtSec && samples.elapsedSec[$0] < result.endedAtSec
            }
            func values(_ column: [Double?]) -> [Double] { kept.compactMap { $0 < column.count ? column[$0] : nil } }
            let powers = values(samples.powerW)
            let distances = values(samples.distanceM)
            result.actualDurationSec = end - start
            result.actualDistanceM = max(0, (distances.last ?? 0) - (distances.first ?? 0))
            result.averagePowerW = RunTrimMetrics.mean(powers)
            result.averageHeartRateBpm = RunTrimMetrics.mean(values(samples.heartRateBpm))
            result.averageSpeedMps = RunTrimMetrics.mean(values(samples.speedMps))
            if let range = step.plannedPowerRange, !powers.isEmpty {
                result.inTargetPct = Double(powers.filter { range.contains($0) }.count) / Double(powers.count) * 100
            } else {
                result.inTargetPct = nil
            }
            return result
        }
    }
}
