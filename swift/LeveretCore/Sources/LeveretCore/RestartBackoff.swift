import Foundation

/// The wait in seconds before the watch starts a stopped stream again.
public struct RestartBackoff: Hashable, Sendable {
    private static let schedule = [1.0, 2.0, 4.0, 8.0]
    private static let capSeconds = 15.0

    public private(set) var failures = 0

    public init() {}

    /// Records one failure and returns the wait in seconds before the next attempt.
    public mutating func failed() -> Double {
        let wait = failures < Self.schedule.count ? Self.schedule[failures] : Self.capSeconds
        failures += 1
        return wait
    }

    /// Resets the failure count after the stream delivers data.
    public mutating func succeeded() {
        failures = 0
    }
}
