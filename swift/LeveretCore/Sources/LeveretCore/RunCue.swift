import Foundation

/// The signal that the watch gives for the step events of one tick.
///
/// The watch plays one short haptic per tick at most, so heart-rate collection does not stall
/// (ADR 0015). A completed workout wins over a step start, and a step start wins over nothing.
public enum RunCue: Hashable, Sendable {
    /// A new step started. The watch shows the step change full screen.
    case stepStarted(stepIndex: Int, stepName: String)
    /// The last step ended.
    case workoutCompleted

    /// Returns the cue for the events of one tick, or `nil` when the tick has no cue.
    ///
    /// The first step of a run starts with the first sample, and that start has no cue.
    public static func cue(for events: [StepEvent]) -> RunCue? {
        var cue: RunCue?
        for event in events {
            switch event {
            case .workoutCompleted:
                return .workoutCompleted
            case let .stepStarted(stepIndex, stepName, _) where stepIndex > 0:
                cue = .stepStarted(stepIndex: stepIndex, stepName: stepName)
            case .stepStarted, .stepCompleted:
                break
            }
        }
        return cue
    }
}
