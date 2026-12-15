import Foundation

/// The condition that ends a workout step.
public enum EndCondition: Hashable, Sendable {
    /// The step ends after this number of seconds.
    case seconds(Double)
    /// The step ends after this distance in metres.
    case metres(Double)
    /// The runner ends the step by hand.
    case manual
}

/// A closed range of power in watts that the runner must hold during a step.
public struct PowerRange: Hashable, Sendable {
    /// The lowest power of the range, in watts.
    public let lower: Double
    /// The highest power of the range, in watts.
    public let upper: Double

    /// Creates a power range. The initializer swaps the bounds when `lower` is above `upper`.
    public init(lower: Double, upper: Double) {
        self.lower = min(lower, upper)
        self.upper = max(lower, upper)
    }

    /// Returns `true` when `watts` is inside the range, bounds included.
    public func contains(_ watts: Double) -> Bool {
        watts >= lower && watts <= upper
    }
}

/// One step of a structured workout.
public struct WorkoutStep: Hashable, Sendable {
    /// The name that the watch shows for the step.
    public let name: String
    /// The condition that ends the step.
    public let end: EndCondition
    /// The target power range of the step, or `nil` for a step without a target.
    public let targetPower: PowerRange?

    /// Creates a workout step.
    public init(name: String, end: EndCondition, targetPower: PowerRange? = nil) {
        self.name = name
        self.end = end
        self.targetPower = targetPower
    }
}

/// Returns the index of the active step at `elapsed` seconds from the start.
///
/// The function walks the steps in order and adds their durations.
/// It returns `nil` when `elapsed` is negative or not finite.
/// It returns `nil` when `elapsed` is at or after the end of the last step.
/// It also returns `nil` when it reaches a step that does not end on time, because time alone cannot place that step.
public func activeStepIndex(in steps: [WorkoutStep], at elapsed: Double) -> Int? {
    guard elapsed.isFinite, elapsed >= 0 else { return nil }
    var stepEnd = 0.0
    for (index, step) in steps.enumerated() {
        guard case let .seconds(duration) = step.end else { return nil }
        stepEnd += max(duration, 0)
        if elapsed < stepEnd { return index }
    }
    return nil
}
