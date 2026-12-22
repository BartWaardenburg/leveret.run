import Foundation

/// The time window of one run for the duplicate rule.
public struct RunTimeWindow: Hashable, Sendable {
    /// The source identifier, for example `healthkit:<bundle>:<UUID>`. An empty text never matches.
    public var sourceId: String
    public var startedAtMs: Int64
    public var durationSec: Double

    public init(sourceId: String, startedAtMs: Int64, durationSec: Double) {
        self.sourceId = sourceId
        self.startedAtMs = startedAtMs
        self.durationSec = durationSec
    }
}

/// The duplicate rule of ADR 0008, the same rule as `isDuplicateRun` in `packages/ingest/src/Duplicate.ts`.
///
/// Two source runs are one run when they share a source identifier, or when they start within
/// 60 seconds of each other and their time windows overlap. The rule has no distance term.
public enum RunDuplicate {
    public static let startToleranceMs: Int64 = 60_000

    /// `true` for equal source identifiers that are not empty, or for starts within 60 seconds with a time overlap.
    ///
    /// Two runs without a duration and with starts within 60 seconds are duplicates, as on the server.
    public static func isDuplicate(_ a: RunTimeWindow, _ b: RunTimeWindow) -> Bool {
        if !a.sourceId.isEmpty, a.sourceId == b.sourceId { return true }
        let startDiff = abs(Double(a.startedAtMs) - Double(b.startedAtMs))
        if startDiff > Double(startToleranceMs) { return false }
        let aEnd = Double(a.startedAtMs) + max(0, a.durationSec) * 1000
        let bEnd = Double(b.startedAtMs) + max(0, b.durationSec) * 1000
        if a.durationSec <= 0, b.durationSec <= 0 { return true }
        let overlapStart = Double(max(a.startedAtMs, b.startedAtMs))
        let overlapEnd = min(aEnd, bEnd)
        return overlapEnd > overlapStart
    }
}
