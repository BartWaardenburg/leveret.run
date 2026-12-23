import Foundation

/// The pages of a live run that one turn of the Digital Crown separates, from the live screen down.
public enum LivePage: Hashable, Sendable {
    case live
    /// The steps that come after the active one.
    case upNext
    /// The averages of each rep.
    case repLaps
    /// The kilometers or the miles, and in a race also the finish time.
    case splits

    /// The pages that a run can fill. A workout with one step has nothing next, and a workout of short reps gives
    /// kilometers that mix the reps with the recoveries.
    public static func pages(isRace: Bool, steps: [PreparedStep]) -> [LivePage] {
        if isRace || steps.isEmpty { return [.live, .splits] }
        let hasReps = steps.filter { $0.kind == .work }.count > 1
        var pages: [LivePage] = [.live]
        if steps.count > 1 { pages.append(.upNext) }
        if hasReps { pages.append(.repLaps) }
        if !hasReps || steps.contains(where: \.hasAutomaticLaps) { pages.append(.splits) }
        return pages
    }
}

/// What is left of a workout, with the active step.
///
/// A workout in which each step ends on time has a time left, and one in which each step ends on distance has a
/// distance left. For all others, a total would be a guess, so only the number of steps is left.
public enum WorkoutLeft: Hashable, Sendable {
    case seconds(Double)
    case meters(Double)
    case steps(Int)

    /// Returns `nil` when `activeIndex` is not a step.
    public init?(steps: [PreparedStep], activeIndex: Int, remaining: StepRemaining) {
        guard steps.indices.contains(activeIndex) else { return nil }
        let later = steps[(activeIndex + 1)...]
        let seconds = later.compactMap { step -> Double? in
            if case let .time(seconds) = step.end { return seconds }
            return nil
        }
        let meters = later.compactMap { step -> Double? in
            if case let .distance(meters) = step.end { return meters }
            return nil
        }
        switch remaining {
        case let .seconds(left) where seconds.count == later.count: self = .seconds(seconds.reduce(left, +))
        case let .meters(left) where meters.count == later.count: self = .meters(meters.reduce(left, +))
        default: self = .steps(later.count + 1)
        }
    }
}

/// The reps of a workout for a table: each work step, with the measures that its columns compare.
public struct RepTable: Hashable, Sendable {
    public struct Row: Hashable, Sendable {
        /// The place of the rep among the work steps of the plan, from 1.
        public let number: Int
        public let summary: WatchStepSummary
    }

    /// The finished reps, in order.
    public let rows: [Row]
    /// The two columns. The first one is the measure of the targets, or the power for reps with different measures.
    public let measures: [StepMeasure]
    /// The target of each rep, or `nil` when the reps have different targets. Only equal reps have a spread.
    public let sharedTarget: PreparedStepTarget?
    private let work: [Int]

    public init(steps: [PreparedStep], completed: [WatchStepSummary]) {
        let work = steps.indices.filter { steps[$0].kind == .work }
        let targets = Set(work.map { steps[$0].target })
        let kinds = Set(targets.map(\.measure))
        let first = (kinds.count == 1 ? kinds.first ?? nil : nil) ?? .power
        self.work = work
        measures = [first, first == .pace ? .power : .pace]
        sharedTarget = targets.count == 1 ? targets.first : nil
        rows = completed.compactMap { summary in
            work.firstIndex(of: summary.stepIndex).map { Row(number: $0 + 1, summary: summary) }
        }
    }

    /// The number of the rep at `index` of the plan, or `nil` for a step that is no rep.
    public func number(ofStep index: Int) -> Int? { work.firstIndex(of: index).map { $0 + 1 } }
}

extension WatchStepSummary {
    /// The average of the open step. The pace waits for ``DistanceSplitter/minimumLapMeters``, as the lap pace does.
    public func liveAverage(of measure: StepMeasure) -> Double? {
        measure == .pace && actualDistanceM < DistanceSplitter.minimumLapMeters ? nil : average(of: measure)
    }
}
