import Foundation

/// The decisions for the Live Activity of a watch recording that moves through this iPhone.
///
/// The phone controller keeps the running activity and calls ``next(current:relay:isForeground:activitiesEnabled:now:)``
/// after each change of the relay and of the scene. The controller then runs the returned steps in order.
public enum SyncActivityPlan {
    /// The time after the last update when the system marks the content as stale.
    public static let staleInterval: TimeInterval = 120
    /// The time that a finished sync stays on the Lock Screen.
    public static let storedDismissal: TimeInterval = 8
    /// The time that a stopped sync stays on the Lock Screen.
    public static let failedDismissal: TimeInterval = 300

    /// The values of the activity that change during the relay.
    public struct Content: Hashable, Sendable {
        public var phase: RecordingRelayProgress.Phase
        /// The share of the bar, from 0 to 1.
        public var fraction: Double

        public init(phase: RecordingRelayProgress.Phase, fraction: Double) {
            self.phase = phase
            self.fraction = fraction
        }
    }

    /// The activity that runs now.
    public struct Current: Hashable, Sendable {
        public var runId: String
        /// The content of the last start or update.
        public var content: Content

        public init(runId: String, content: Content) {
            self.runId = runId
            self.content = content
        }
    }

    /// When the system removes an ended activity from the Lock Screen.
    public enum Dismissal: Hashable, Sendable {
        case immediate
        case at(Date)
    }

    /// One step for the controller.
    public enum Step: Hashable, Sendable {
        /// Requests a new activity for the relay.
        case start(RecordingRelayProgress, Content, staleDate: Date)
        /// Updates the running activity.
        case update(Content, staleDate: Date)
        /// Ends the running activity with its final content.
        case end(Content, dismissal: Dismissal)
    }

    /// Returns the steps for the relay `relay` and the running activity `current`, in order. An empty array means no change.
    ///
    /// - Parameters:
    ///   - isForeground: `true` when the scene of the phone is active. Only an app in the foreground can start an activity.
    ///   - activitiesEnabled: `true` when the runner allows Live Activities for Leveret.
    public static func next(
        current: Current?,
        relay: RecordingRelayProgress?,
        isForeground: Bool,
        activitiesEnabled: Bool,
        now: Date
    ) -> [Step] {
        let staleDate = now.addingTimeInterval(staleInterval)
        guard let relay else {
            guard let current else { return [] }
            return [.end(current.content, dismissal: .immediate)]
        }
        let content = Content(phase: relay.phase, fraction: relay.fraction)
        let isActive = relay.phase == .transferring || relay.phase == .uploading
        let canStart = isActive && isForeground && activitiesEnabled

        guard let current else {
            return canStart ? [.start(relay, content, staleDate: staleDate)] : []
        }
        guard current.runId == relay.runId else {
            var steps: [Step] = [.end(current.content, dismissal: .immediate)]
            if canStart { steps.append(.start(relay, content, staleDate: staleDate)) }
            return steps
        }
        switch relay.phase {
        case .transferring, .uploading:
            let changed = current.content.phase != relay.phase
                || wholePercent(current.content.fraction) != wholePercent(relay.fraction)
            return changed ? [.update(content, staleDate: staleDate)] : []
        case .stored:
            return [.end(Content(phase: .stored, fraction: 1), dismissal: .at(now.addingTimeInterval(storedDismissal)))]
        case .failed:
            return [.end(content, dismissal: .at(now.addingTimeInterval(failedDismissal)))]
        }
    }

    /// Returns the whole percent of a bar share, rounded down, from 0 to 100.
    ///
    /// A tolerance of one billionth keeps a share such as 0.29 at 29, because `0.29 * 100` is a little under 29.
    public static func wholePercent(_ fraction: Double) -> Int {
        guard fraction.isFinite else { return 0 }
        return min(100, Int((min(max(fraction, 0), 1) * 100 + 1e-9).rounded(.down)))
    }
}
