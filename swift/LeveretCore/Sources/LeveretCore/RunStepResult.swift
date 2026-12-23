import Foundation

/// The planned and the done values of one workout step of a recorded run, from `RunStepResult`
/// in `packages/contract/src/Runs.ts`. `GET /runs/:runId` returns them in `stepResults`.
public struct RunStepResult: Codable, Hashable, Sendable, Identifiable {
    public var stepIndex: Int
    public var name: String
    public var kind: PreparedStepKind
    /// `true` for a lap of a run without a plan. An older server does not send it.
    public var isLap: Bool?
    public var startedAtSec: Int
    public var endedAtSec: Int
    public var actualDurationSec: Int
    public var actualDistanceM: Double
    public var averagePowerW: Double?
    public var averageHeartRateBpm: Double?
    public var averageSpeedMps: Double?
    public var plannedDurationSec: Double?
    public var plannedDistanceM: Double?
    public var plannedMinPowerW: Double?
    public var plannedMaxPowerW: Double?
    /// The heart rate target. An older server does not send it.
    public var plannedMinHeartRateBpm: Double?
    public var plannedMaxHeartRateBpm: Double?
    /// The pace target in seconds for each kilometer. An older server does not send it.
    public var plannedMinPaceSecPerKm: Double?
    public var plannedMaxPaceSecPerKm: Double?
    /// The share of the step inside the target, from 0 to 100.
    public var inTargetPct: Double?

    public var id: Int { stepIndex }

    public init(
        stepIndex: Int,
        name: String,
        kind: PreparedStepKind,
        isLap: Bool? = nil,
        startedAtSec: Int,
        endedAtSec: Int,
        actualDurationSec: Int,
        actualDistanceM: Double,
        averagePowerW: Double? = nil,
        averageHeartRateBpm: Double? = nil,
        averageSpeedMps: Double? = nil,
        plannedDurationSec: Double? = nil,
        plannedDistanceM: Double? = nil,
        plannedMinPowerW: Double? = nil,
        plannedMaxPowerW: Double? = nil,
        plannedMinHeartRateBpm: Double? = nil,
        plannedMaxHeartRateBpm: Double? = nil,
        plannedMinPaceSecPerKm: Double? = nil,
        plannedMaxPaceSecPerKm: Double? = nil,
        inTargetPct: Double? = nil
    ) {
        self.stepIndex = stepIndex
        self.name = name
        self.kind = kind
        self.isLap = isLap
        self.startedAtSec = startedAtSec
        self.endedAtSec = endedAtSec
        self.actualDurationSec = actualDurationSec
        self.actualDistanceM = actualDistanceM
        self.averagePowerW = averagePowerW
        self.averageHeartRateBpm = averageHeartRateBpm
        self.averageSpeedMps = averageSpeedMps
        self.plannedDurationSec = plannedDurationSec
        self.plannedDistanceM = plannedDistanceM
        self.plannedMinPowerW = plannedMinPowerW
        self.plannedMaxPowerW = plannedMaxPowerW
        self.plannedMinHeartRateBpm = plannedMinHeartRateBpm
        self.plannedMaxHeartRateBpm = plannedMaxHeartRateBpm
        self.plannedMinPaceSecPerKm = plannedMinPaceSecPerKm
        self.plannedMaxPaceSecPerKm = plannedMaxPaceSecPerKm
        self.inTargetPct = inTargetPct
    }

    /// The pace in seconds per kilometer, or `nil` for a step without movement. See ``RunFormat/averagePace(meters:seconds:meanSpeedMps:)``.
    public var averagePaceSecPerKm: Double? {
        RunFormat.averagePace(meters: actualDistanceM, seconds: Double(actualDurationSec), meanSpeedMps: averageSpeedMps)
    }

    /// `true` for a work step of a plan. The kind of a lap is also `work`, and a lap is no rep.
    public var isRep: Bool { kind == .work && isLap != true }

    /// The planned power range, or `nil` when the step had no power target.
    public var plannedPowerRange: ClosedRange<Double>? {
        Self.range(plannedMinPowerW, plannedMaxPowerW)
    }

    /// The target of the step, or `nil` when the answer names none.
    public var target: PreparedStepTarget? {
        if let power = plannedPowerRange { return .power(minWatts: power.lowerBound, maxWatts: power.upperBound) }
        if let heart = Self.range(plannedMinHeartRateBpm, plannedMaxHeartRateBpm) {
            return .heartRate(minBeatsPerMinute: heart.lowerBound, maxBeatsPerMinute: heart.upperBound)
        }
        return Self.range(plannedMinPaceSecPerKm, plannedMaxPaceSecPerKm).map {
            .pace(minSecondsPerKilometer: $0.lowerBound, maxSecondsPerKilometer: $0.upperBound)
        }
    }

    private static func range(_ low: Double?, _ high: Double?) -> ClosedRange<Double>? {
        guard let low, let high, low <= high else { return nil }
        return low...high
    }

    /// The target that every work step shares, or `nil` when one work step has no target or another target.
    ///
    /// A run without work steps has no shared target.
    public static func sharedWorkTarget(_ steps: [RunStepResult]) -> PreparedStepTarget? {
        let work = steps.filter(\.isRep)
        guard let first = work.first?.target else { return nil }
        return work.allSatisfy({ $0.target == first }) ? first : nil
    }
}

extension RunStepResult {
    /// Builds the step results of a run from its plan and its 1 Hz samples.
    ///
    /// The server computes the step results of an uploaded run. The phone uses this function only for a run
    /// whose plan it holds but whose server results it lacks, such as the demo data.
    public static func derive(steps: [PreparedStep], elapsedSec: [Int], powerW: [Double?]) -> [RunStepResult] {
        var start = 0.0
        return zip(steps, WorkoutStripLayout.seconds(steps)).enumerated().map { index, pair in
            let (step, seconds) = pair
            defer { start += seconds }
            let end = start + seconds
            let powers = zip(elapsedSec, powerW).compactMap { elapsed, power -> Double? in
                Double(elapsed) >= start && Double(elapsed) < end ? power : nil
            }
            var low: Double?
            var high: Double?
            if case let .power(minWatts, maxWatts) = step.target {
                low = minWatts
                high = maxWatts
            }
            let inside = powers.filter { power in
                guard let low, let high else { return false }
                return power >= low && power <= high
            }.count
            var heart: (low: Double, high: Double)?
            var pace: (low: Double, high: Double)?
            if case let .heartRate(low, high) = step.target { heart = (low, high) }
            if case let .pace(low, high) = step.target { pace = (low, high) }
            let plannedSeconds: Double? = if case let .time(value) = step.end { value } else { nil }
            let plannedMeters: Double? = if case let .distance(value) = step.end { value } else { nil }
            return RunStepResult(
                stepIndex: index,
                name: step.name,
                kind: step.kind,
                startedAtSec: Int(start.rounded()),
                endedAtSec: Int(end.rounded()),
                actualDurationSec: Int(seconds.rounded()),
                actualDistanceM: 0,
                averagePowerW: powers.isEmpty ? nil : powers.reduce(0, +) / Double(powers.count),
                plannedDurationSec: plannedSeconds,
                plannedDistanceM: plannedMeters,
                plannedMinPowerW: low,
                plannedMaxPowerW: high,
                plannedMinHeartRateBpm: heart?.low,
                plannedMaxHeartRateBpm: heart?.high,
                plannedMinPaceSecPerKm: pace?.low,
                plannedMaxPaceSecPerKm: pace?.high,
                inTargetPct: low == nil || powers.isEmpty ? nil : Double(inside) / Double(powers.count) * 100
            )
        }
    }

    /// The share of the work time inside the target, from 0 to 1, with the rule of ``StepScore``.
    public static func inTargetShare(_ results: [RunStepResult]) -> Double? {
        StepScore.share(of: results.map {
            StepScore(isRep: $0.isRep, durationSec: $0.actualDurationSec, inTargetPct: $0.inTargetPct)
        })
    }
}

/// What one step gives to the share in target of its run.
///
/// Only the reps count, and each rep weighs by its time. A run of one step with a target counts that step, also when
/// it is no rep. `countedSteps` in `apps/web/src/app/pages/review/steps.ts` uses the same rule, and
/// `packages/contract/vectors/run-in-target.json` holds the shared cases.
struct StepScore {
    let isRep: Bool
    let durationSec: Int
    /// The share of the step in its target in percent, or `nil` for a step without a target or a reading.
    let inTargetPct: Double?

    /// The share of a run from 0 to 1 in whole percents, or `nil` when no step counts.
    ///
    /// The rounding is on the percentage, as on the web. As a fraction, 57.5% is 0.575, and that times 100 is less
    /// than 57.5, so a view would show 57%.
    static func share(of steps: [StepScore]) -> Double? {
        let counted = steps.filter { ($0.isRep || steps.count == 1) && $0.inTargetPct != nil && $0.durationSec > 0 }
        let total = counted.reduce(0) { $0 + Double($1.durationSec) }
        guard total > 0 else { return nil }
        return (counted.reduce(0) { $0 + Double($1.durationSec) * ($1.inTargetPct ?? 0) } / total).rounded() / 100
    }
}
