import Foundation

/// A short haptic pattern of the watch.
public enum HapticPattern: Hashable, Sendable {
    /// A new step started.
    case stepChange
    /// The workout ended.
    case workoutEnd
    /// An action failed, for example an upload.
    case failure
}

/// Plays haptic patterns, for example the Taptic Engine of the watch.
public protocol HapticPlayer: Sendable {
    /// Plays `pattern` one time.
    func play(_ pattern: HapticPattern)
}

/// A haptic player that keeps the patterns in order, for tests and previews.
public final class FakeHapticPlayer: HapticPlayer, @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [HapticPattern] = []

    public init() {}

    /// The patterns that the player received, in order.
    public var played: [HapticPattern] {
        lock.withLock { recorded }
    }

    public func play(_ pattern: HapticPattern) {
        lock.withLock { recorded.append(pattern) }
    }
}
