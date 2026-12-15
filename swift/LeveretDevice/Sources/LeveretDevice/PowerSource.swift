import Foundation

/// One power reading from a power source.
public struct PowerSample: Hashable, Sendable {
    /// The time of the reading.
    public let timestamp: Date
    /// The power in watts.
    public let watts: Double

    /// Creates a power sample.
    public init(timestamp: Date, watts: Double) {
        self.timestamp = timestamp
        self.watts = watts
    }
}

/// A source of running power, for example the pod or the watch.
public protocol PowerSource: Sendable {
    /// Returns a stream of power samples. The stream finishes when the source stops.
    func samples() -> AsyncStream<PowerSample>
}

/// A power source that replays a fixed list of samples, for tests and previews.
public struct FakePowerSource: PowerSource {
    /// The samples that the source replays, in order.
    public let recorded: [PowerSample]

    /// Creates a fake source that replays `recorded`.
    public init(recorded: [PowerSample]) {
        self.recorded = recorded
    }

    /// Returns a stream that yields each recorded sample in order and then finishes.
    public func samples() -> AsyncStream<PowerSample> {
        AsyncStream { continuation in
            for sample in recorded {
                continuation.yield(sample)
            }
            continuation.finish()
        }
    }
}
