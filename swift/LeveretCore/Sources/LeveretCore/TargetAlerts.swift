import Foundation

/// The side of the target that the runner is on for too long.
public enum TargetAlert: Hashable, Sendable {
    /// More effort than the target.
    case over
    /// Less effort than the target.
    case under
}

/// Decides when the watch plays a haptic for a value outside the target of the step.
///
/// A haptic stops the heart rate sensor for a moment (ADR 0005), so an alert is rare: the value is outside the
/// target for ``outsideSeconds`` without a break, and there is one alert per ``repeatSeconds`` at most.
/// The first ``settleSeconds`` of a step do not count, because the runner and the average still move to the new target.
///
/// The rule works on the moving seconds of the run. A step without a target, a stale sensor and a run without
/// its power targets all give the zone ``TargetZoneStatus/none``, which never gives an alert.
public struct TargetAlerts: Hashable, Sendable {
    /// The seconds outside the target, on one side and without a break, before an alert.
    public static let outsideSeconds = 10.0
    /// The seconds at the start of a step that do not count.
    public static let settleSeconds = 15.0
    /// The shortest time between two alerts in seconds.
    public static let repeatSeconds = 60.0

    private var side: TargetAlert?
    private var outsideSince = 0.0
    private var lastAlert: Double?

    public init() {}

    /// Takes the zone of the live value at `time`, and returns the alert that the watch must play now.
    ///
    /// - Parameters:
    ///   - zone: The zone of the live value against the target of the active step.
    ///   - stepSeconds: The seconds since the start of the active step.
    ///   - time: The moving seconds of the run.
    ///   - isBlocked: `true` when another haptic plays in this second. The alert then waits for the next second.
    public mutating func update(zone: TargetZoneStatus, stepSeconds: Double, at time: Double, isBlocked: Bool = false) -> TargetAlert? {
        guard stepSeconds >= Self.settleSeconds, let now = Self.side(of: zone) else {
            interrupt()
            return nil
        }
        if side != now {
            side = now
            outsideSince = time
        }
        guard !isBlocked, time - outsideSince >= Self.outsideSeconds else { return nil }
        if let lastAlert, time - lastAlert < Self.repeatSeconds { return nil }
        lastAlert = time
        return now
    }

    /// Starts the count again, for example after a pause. The time of the last alert stays.
    public mutating func interrupt() {
        side = nil
    }

    private static func side(of zone: TargetZoneStatus) -> TargetAlert? {
        switch zone {
        case .over: return .over
        case .under: return .under
        case .inTarget, .none: return nil
        }
    }
}
