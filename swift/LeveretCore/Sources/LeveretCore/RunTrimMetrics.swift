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
    /// of a trimmed run start again at zero. A step outside `trim` is left out. A whole step keeps the values of the
    /// server. A step that `trim` cuts gets its values from `samples`, which are the kept samples, with the rules of
    /// `computeStepResults` in `packages/ingest/src/RecordingCodec.ts`: the averages use the rows from the start to
    /// before the end of the step, and the distance runs to the first row at or after the end.
    ///
    /// `targets` holds the target of each step index that the phone knows. The response has only the limits of a power
    /// target. See `inTargetPct(of:)` for a step with another target.
    public static func trimmed(
        _ results: [RunStepResult], to trim: RunTrimRange, samples: RunSampleSet, targets: [Int: PreparedStepTarget] = [:]
    ) -> [RunStepResult] {
        results.compactMap { step in
            let start = max(step.startedAtSec, trim.startSec)
            let end = min(step.endedAtSec, trim.endSec)
            guard end > start else { return nil }
            var result = step
            result.startedAtSec = start - trim.startSec
            result.endedAtSec = end - trim.startSec
            guard start != step.startedAtSec || end != step.endedAtSec else { return result }

            let rows = samples.elapsedSec
            let from = rows.firstIndex { $0 >= result.startedAtSec } ?? rows.count
            let to = max(from, rows.firstIndex { $0 >= result.endedAtSec } ?? rows.count)
            let cut = StepSamples(samples, rows: from..<to)
            let distances = StepSamples.values(samples.distanceM, in: from..<min(to + 1, rows.count))
            result.actualDurationSec = end - start
            result.actualDistanceM = rounded(max(0, (distances.last ?? 0) - (distances.first ?? 0)), 10)
            result.averagePowerW = RunTrimMetrics.mean(cut.powerW).map { rounded($0, 10) }
            result.averageHeartRateBpm = RunTrimMetrics.mean(cut.heartRateBpm)?.rounded()
            result.averageSpeedMps = RunTrimMetrics.mean(cut.speedMps).map { rounded($0, 1000) }
            let target = step.plannedPowerRange.map { PreparedStepTarget.power(minWatts: $0.lowerBound, maxWatts: $0.upperBound) }
                ?? targets[step.stepIndex]
            result.inTargetPct = target.map { cut.inTargetPct($0) } ?? cut.inTargetPct(of: step)
            return result
        }
    }

    private static func rounded(_ value: Double, _ factor: Double) -> Double { (value * factor).rounded() / factor }
}

/// The valid samples of the rows of one step.
private struct StepSamples {
    let powerW: [Double]
    let heartRateBpm: [Double]
    let speedMps: [Double]

    init(_ samples: RunSampleSet, rows: Range<Int>) {
        powerW = Self.values(samples.powerW, in: rows)
        heartRateBpm = Self.values(samples.heartRateBpm, in: rows)
        speedMps = Self.values(samples.speedMps, in: rows)
    }

    static func values(_ column: [Double?], in rows: Range<Int>) -> [Double] {
        rows.clamped(to: column.indices).compactMap { column[$0] }.filter(\.isFinite)
    }

    private var paces: [Double] { speedMps.filter { $0 > 0 }.map { 1000 / $0 } }

    /// The share of the valid samples inside `target` in percent, or `nil` without a target or a sample.
    func inTargetPct(_ target: PreparedStepTarget) -> Double? {
        let (values, low, high): ([Double], Double, Double)
        switch target {
        case .none: return nil
        case let .power(minWatts, maxWatts): (values, low, high) = (powerW, minWatts, maxWatts)
        case let .heartRate(minBeats, maxBeats): (values, low, high) = (heartRateBpm, minBeats, maxBeats)
        case let .pace(minSeconds, maxSeconds): (values, low, high) = (paces, minSeconds, maxSeconds)
        }
        guard !values.isEmpty else { return nil }
        let inside = values.filter { $0 >= low && $0 <= high }.count
        return (Double(inside) / Double(values.count) * 1000).rounded() / 10
    }

    /// The share for a part of `step` whose heart rate or pace target the phone does not know.
    ///
    /// When every sample or no sample of the whole step is in the target, the same holds for each part. Another
    /// share does not tell which samples are in the target, so the part has no value.
    func inTargetPct(of step: RunStepResult) -> Double? {
        // The server rounds to 0.1 percent, so in a longer step 0 and 100 can hide a sample.
        guard let share = step.inTargetPct, share == 0 || share == 100, step.actualDurationSec < 2000,
              !heartRateBpm.isEmpty, !paces.isEmpty
        else { return nil }
        return share
    }
}
