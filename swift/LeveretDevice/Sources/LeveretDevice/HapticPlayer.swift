import Foundation

/// A short haptic pattern of the watch.
public enum HapticPattern: Hashable, Sendable {
    /// A new step or lap started, or the run continues after a pause.
    case stepChange
    /// The run paused.
    case pause
    /// The workout ended.
    case workoutEnd
    /// An action failed, for example an upload.
    case failure
    /// The value of the step is over its target.
    case overTarget
    /// The value of the step is under its target.
    case underTarget
    /// A tap changed a choice on the screen, for example the direction of the map.
    case selection
}

/// A short haptic pattern of a button that the runner holds.
public enum HoldHapticPattern: Hashable, Sendable {
    /// The hold started.
    case start
    /// The hold was long enough, and the action of the button runs.
    case confirmed
}

/// Plays haptic patterns, for example the Taptic Engine of the watch.
public protocol HapticPlayer: Sendable {
    /// Plays `pattern` one time.
    func play(_ pattern: HapticPattern)
    /// Plays the hold `pattern` one time.
    func play(_ pattern: HoldHapticPattern)
}

/// A haptic player that keeps the patterns in order, for tests and previews.
public final class FakeHapticPlayer: HapticPlayer, @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [HapticPattern] = []
    private var recordedHolds: [HoldHapticPattern] = []

    public init() {}

    /// The patterns that the player received, in order.
    public var played: [HapticPattern] {
        lock.withLock { recorded }
    }

    /// The hold patterns that the player received, in order.
    public var playedHolds: [HoldHapticPattern] {
        lock.withLock { recordedHolds }
    }

    public func play(_ pattern: HapticPattern) {
        lock.withLock { recorded.append(pattern) }
    }

    public func play(_ pattern: HoldHapticPattern) {
        lock.withLock { recordedHolds.append(pattern) }
    }
}
