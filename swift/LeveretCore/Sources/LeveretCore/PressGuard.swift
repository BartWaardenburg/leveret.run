import Foundation

/// Drops a second press inside ``interval``, so a double press by accident does not end two steps.
///
/// The interval runs from the last press that counted.
public struct PressGuard: Hashable, Sendable {
    /// The seconds after a press in which another press does not count.
    public static let interval = 1.0

    private var last: Double?

    public init() {}

    /// Returns `true` when a press at `time` counts. The time is in seconds.
    public mutating func accepts(at time: Double) -> Bool {
        if let last, time >= last, time - last < Self.interval { return false }
        last = time
        return true
    }
}
