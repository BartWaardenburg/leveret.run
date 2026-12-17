import Foundation

/// An inclusive trim range in seconds on the original timeline of a run, from `RunTrimRange`.
public struct RunTrimRange: Codable, Hashable, Sendable {
    public var startSec: Int
    public var endSec: Int

    public init(startSec: Int, endSec: Int) {
        self.startSec = startSec
        self.endSec = endSec
    }

    /// The kept seconds.
    public var durationSec: Int { max(0, endSec - startSec) }
}

/// The rules of the trim editor, with the limits of `validateTrimRange` in `packages/models/src/Trim.ts`.
public enum RunTrim {
    /// The fewest seconds that a trimmed run keeps.
    public static let minimumSec = 10

    /// Returns `range` inside `0...durationSec` with at least `minimumSec` between the ends.
    ///
    /// A start that leaves too little room moves back, so the end stays where the runner put it.
    public static func clamped(_ range: RunTrimRange, durationSec: Int) -> RunTrimRange {
        clamped(range, within: RunTrimRange(startSec: 0, endSec: max(minimumSec, durationSec)))
    }

    /// Returns `range` inside `window` with at least `minimumSec` between the ends.
    ///
    /// A run that has a trim keeps only the samples of its current trim, so a new trim stays inside that window.
    /// A start that leaves too little room moves back, but never before the start of `window`.
    public static func clamped(_ range: RunTrimRange, within window: RunTrimRange) -> RunTrimRange {
        let lower = max(0, window.startSec)
        let upper = max(lower + minimumSec, window.endSec)
        let end = min(upper, max(lower + minimumSec, range.endSec))
        let start = min(max(lower, range.startSec), end - minimumSec)
        return RunTrimRange(startSec: max(lower, start), endSec: end)
    }

    /// Returns `true` when the server accepts `range` for a run of `durationSec` seconds.
    public static func isValid(_ range: RunTrimRange, durationSec: Int) -> Bool {
        durationSec >= minimumSec
            && range.startSec >= 0
            && range.endSec <= durationSec
            && range.endSec - range.startSec >= minimumSec
    }

    /// Returns `true` when `range` keeps the full run, so a trim changes nothing.
    public static func isFull(_ range: RunTrimRange, durationSec: Int) -> Bool {
        range.startSec <= 0 && range.endSec >= durationSec
    }
}
