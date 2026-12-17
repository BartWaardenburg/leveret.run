import Foundation

/// One point of a power curve: the best mean power over a duration.
public struct PowerCurvePoint: Codable, Hashable, Sendable {
    public let durationSec: Int
    public let watts: Double

    public init(durationSec: Int, watts: Double) {
        self.durationSec = durationSec
        self.watts = watts
    }
}

/// A two-parameter critical power fit, `P(t) = W' / t + CP`.
///
/// The rules match `fitCriticalPower` in `packages/models/src/CriticalPower.ts`: efforts from 2 to 15 minutes,
/// at least 3 distinct durations, `W'` of 1000 J or more, and a standard error of CP of 5 % or less.
public struct CriticalPowerFit: Hashable, Sendable {
    public static let minDurationSec = 120
    public static let maxDurationSec = 900
    public static let minEfforts = 3
    public static let maxStandardErrorPct = 5.0
    public static let minWPrimeJoules = 1000.0

    public let cpWatts: Double
    public let wPrimeJoules: Double
    public let standardErrorPct: Double
    public let effortCount: Int

    /// Returns the modelled power for `durationSec`.
    public func watts(at durationSec: Double) -> Double {
        guard durationSec > 0 else { return cpWatts }
        return cpWatts + wPrimeJoules / durationSec
    }

    /// Returns the fit of `points`, or `nil` when the rules refuse the fit.
    public static func fit(_ points: [PowerCurvePoint]) -> CriticalPowerFit? {
        var best: [Int: Double] = [:]
        for point in points where point.watts.isFinite && point.watts > 0
            && point.durationSec >= minDurationSec && point.durationSec <= maxDurationSec {
            best[point.durationSec] = max(best[point.durationSec] ?? 0, point.watts)
        }
        let count = best.count
        guard count >= minEfforts else { return nil }
        let xs = best.keys.sorted().map { 1 / Double($0) }
        let ys = best.keys.sorted().compactMap { best[$0] }
        let meanX = xs.reduce(0, +) / Double(count)
        let meanY = ys.reduce(0, +) / Double(count)
        var sxx = 0.0
        var sxy = 0.0
        for index in 0..<count {
            sxx += (xs[index] - meanX) * (xs[index] - meanX)
            sxy += (xs[index] - meanX) * (ys[index] - meanY)
        }
        guard sxx.isFinite, sxx > 0 else { return nil }
        let wPrime = sxy / sxx
        let cp = meanY - wPrime * meanX
        guard cp.isFinite, wPrime.isFinite, cp > 0, wPrime >= minWPrimeJoules else { return nil }
        var sse = 0.0
        for index in 0..<count {
            let residual = ys[index] - (cp + wPrime * xs[index])
            sse += residual * residual
        }
        let residualError = (sse / Double(count - 2)).squareRoot()
        let cpError = residualError * (1 / Double(count) + meanX * meanX / sxx).squareRoot()
        let errorPct = cpError / cp * 100
        guard errorPct.isFinite, errorPct <= maxStandardErrorPct else { return nil }
        return CriticalPowerFit(cpWatts: cp, wPrimeJoules: wPrime, standardErrorPct: errorPct, effortCount: count)
    }

    /// Returns the best watts for each duration over all `curves`, sorted by duration.
    public static func envelope(_ curves: [[PowerCurvePoint]]) -> [PowerCurvePoint] {
        var best: [Int: Double] = [:]
        for point in curves.joined() where point.watts.isFinite && point.watts > 0 && point.durationSec > 0 {
            best[point.durationSec] = max(best[point.durationSec] ?? 0, point.watts)
        }
        return best.keys.sorted().compactMap { duration in
            best[duration].map { PowerCurvePoint(durationSec: duration, watts: $0) }
        }
    }
}

/// A finish time range for the half marathon from the best efforts of shorter distances.
///
/// Each effort gives a Riegel prediction, `T2 = T1 * (D2 / D1) ^ 1.06`. The range spans the predictions and the
/// middle is their median. DESIGN.md records that this formula is not calibrated.
public struct RaceTimeRange: Hashable, Sendable {
    public static let riegelExponent = 1.06

    public let fastestSec: Double
    public let likelySec: Double
    public let slowestSec: Double

    /// Returns the range for `targetM` from `efforts`, or `nil` without a usable effort.
    ///
    /// Only efforts from 3 km up to the target count, because shorter efforts overrate the endurance.
    public static func predict(targetM: Double = RaceGoal.halfMarathonMeters, from efforts: [EffortRecord]) -> RaceTimeRange? {
        let predictions = efforts
            .filter { $0.distanceM >= 3000 && Double($0.distanceM) < targetM && $0.elapsedSeconds > 0 }
            .map { $0.elapsedSeconds * pow(targetM / Double($0.distanceM), riegelExponent) }
            .sorted()
        guard let fastest = predictions.first, let slowest = predictions.last else { return nil }
        let middle = predictions.count / 2
        let likely = predictions.count % 2 == 0
            ? (predictions[middle - 1] + predictions[middle]) / 2
            : predictions[middle]
        return RaceTimeRange(fastestSec: fastest, likelySec: likely, slowestSec: slowest)
    }
}
