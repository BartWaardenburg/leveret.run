import Foundation

/// The moving time of a run: the seconds that the run ran, without the pauses.
///
/// The clock converts a wall-clock time to moving seconds. A sensor reading then counts at the
/// moving second of its own timestamp, and not at the time of the next sample. A late sample
/// therefore does not move a reading later.
public struct MovingClock: Hashable, Sendable {
    /// The moving seconds before the running segment.
    public private(set) var base: Double
    /// The wall-clock start of the running segment, or `nil` while the clock stands still.
    public private(set) var segmentStart: Date?

    /// Creates a clock that stands still at `base` moving seconds. A base that is not finite or negative gives `0`.
    public init(base: Double = 0) {
        self.base = base.isFinite ? max(base, 0) : 0
    }

    /// `true` while the clock runs.
    public var isRunning: Bool { segmentStart != nil }

    /// Starts a running segment at `date`. A running clock ignores the call.
    public mutating func start(at date: Date) {
        guard segmentStart == nil else { return }
        segmentStart = date
    }

    /// Ends the running segment at `date` and adds its length to ``base``.
    public mutating func stop(at date: Date) {
        base = seconds(at: date)
        segmentStart = nil
    }

    /// Returns the moving seconds at `date`.
    ///
    /// A clock that stands still gives ``base``. A date before the start of the running segment gives ``base`` too.
    public func seconds(at date: Date) -> Double {
        guard let segmentStart else { return base }
        return base + max(date.timeIntervalSince(segmentStart), 0)
    }
}
