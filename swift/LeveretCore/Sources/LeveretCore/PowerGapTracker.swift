import Foundation

/// A period without power readings that is longer than the limit of a ``PowerGapTracker``.
public struct PowerGap: Hashable, Sendable {
    /// The seconds from the start of the session to the last reading before the gap.
    public let start: Double
    /// The length of the gap in seconds.
    public let length: Double

    /// Creates a gap.
    public init(start: Double, length: Double) {
        self.start = start
        self.length = length
    }
}

/// Measures the periods between power readings.
///
/// The tracker works on seconds from the start of a session, so it reads no clock.
/// A gap is the time between two readings. Before the first reading, the gap starts at the start of the session.
/// During a run, ``openGap(at:)`` gives the live gap of a lost pod, and ``totalGapSeconds(at:)`` the sum of all gaps.
/// At the end of the session, ``finish(at:)`` closes the gap after the last reading.
public struct PowerGapTracker: Hashable, Sendable {
    /// A gap longer than this number of seconds goes into ``gaps``.
    public let limit: Double
    /// The time of the last reading, or the start of the session before the first reading.
    public private(set) var lastReading: Double = 0
    /// The longest gap up to the last reading or the last call of ``currentGap(at:)``.
    public private(set) var maximumGap: Double = 0
    /// The closed gaps longer than ``limit``, in order.
    public private(set) var gaps: [PowerGap] = []
    /// `true` after ``finish(at:)``. A finished tracker ignores readings.
    public private(set) var isFinished = false

    /// Creates a tracker for a session that starts at `start` seconds. The ADR 0005 spike uses a limit of 3 seconds.
    ///
    /// A run that continues after an interruption starts at its moving time, so the time before the
    /// interruption is not a gap. A start that is not finite or negative gives `0`.
    public init(limit: Double = 3, startingAt start: Double = 0) {
        self.limit = limit
        lastReading = start.isFinite ? max(start, 0) : 0
    }

    /// Creates a tracker that continues a session with the closed `gaps` and the last reading at `lastReading` seconds.
    ///
    /// A run that continues after an interruption uses this to keep the gaps of its journal. The tracker
    /// keeps only the gaps that are finite and longer than `limit`, in the order of their start.
    /// The last reading is never earlier than the end of the last gap.
    public init(limit: Double = 3, gaps: [PowerGap], lastReading: Double) {
        self.limit = limit
        let kept = gaps
            .filter { $0.start.isFinite && $0.length.isFinite && $0.start >= 0 && $0.length > limit }
            .sorted { $0.start < $1.start }
        self.gaps = kept
        maximumGap = kept.map(\.length).max() ?? 0
        let end = kept.last.map { $0.start + $0.length } ?? 0
        self.lastReading = max(lastReading.isFinite ? lastReading : 0, end, 0)
    }

    /// The sum of the lengths of the closed ``gaps`` in seconds.
    public var totalGapSeconds: Double {
        gaps.reduce(0) { $0 + $1.length }
    }

    /// Returns the length of the open gap at `time` when it is longer than ``limit``, otherwise `nil`.
    ///
    /// The call does not change the tracker. A finished tracker has no open gap.
    public func openGap(at time: Double) -> Double? {
        guard !isFinished, time.isFinite, time >= lastReading else { return nil }
        let length = time - lastReading
        return length > limit ? length : nil
    }

    /// Returns the sum of the closed gaps and the open gap at `time`, in seconds.
    public func totalGapSeconds(at time: Double) -> Double {
        totalGapSeconds + (openGap(at: time) ?? 0)
    }

    /// Adds a reading at `time` seconds from the start.
    ///
    /// Returns the gap that the reading closes when that gap is longer than ``limit``, otherwise `nil`.
    /// The tracker ignores a reading that is not finite or earlier than the last reading.
    @discardableResult
    public mutating func record(at time: Double) -> PowerGap? {
        guard !isFinished, time.isFinite, time >= lastReading else { return nil }
        let gap = closeGap(at: time)
        lastReading = time
        return gap
    }

    /// Ends the session at `time` seconds from the start.
    ///
    /// Returns the gap from the last reading to `time` when that gap is longer than ``limit``, otherwise `nil`.
    /// Without readings, the gap starts at the start of the session.
    /// After this call, the tracker ignores readings and other calls of this method.
    @discardableResult
    public mutating func finish(at time: Double) -> PowerGap? {
        guard !isFinished else { return nil }
        isFinished = true
        guard time.isFinite, time >= lastReading else { return nil }
        return closeGap(at: time)
    }

    /// Returns the open gap at `time` seconds from the start, and keeps it in ``maximumGap``.
    ///
    /// Use this to show a gap that has not ended yet, for example while the pod is out of range.
    @discardableResult
    public mutating func currentGap(at time: Double) -> Double {
        guard !isFinished, time.isFinite, time >= lastReading else { return 0 }
        let length = time - lastReading
        maximumGap = max(maximumGap, length)
        return length
    }

    private mutating func closeGap(at time: Double) -> PowerGap? {
        let length = time - lastReading
        maximumGap = max(maximumGap, length)
        guard length > limit else { return nil }
        let gap = PowerGap(start: lastReading, length: length)
        gaps.append(gap)
        return gap
    }
}
