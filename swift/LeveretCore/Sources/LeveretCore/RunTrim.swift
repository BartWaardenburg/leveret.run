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
        let total = max(minimumSec, durationSec)
        let end = min(total, max(minimumSec, range.endSec))
        let start = min(max(0, range.startSec), end - minimumSec)
        return RunTrimRange(startSec: max(0, start), endSec: end)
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
