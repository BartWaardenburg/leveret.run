import Foundation

/// The two documents of the watch with the time of their last good read.
///
/// The phone reads `GET /runs/next` and `GET /prepared-runs` with separate requests, and one of them can fail. The
/// watch prefers the second document, so an old copy of it would hide a newer answer of the first one.
public struct WatchPlanDocuments: Codable, Hashable, Sendable {
    /// The documents for the application context.
    public struct Outgoing: Hashable, Sendable {
        /// The time of the read of each document in this value.
        public let readAtMs: Int64
        /// The body of `GET /runs/next`, or `nil` when its last good read is older.
        public let nextRunsJSON: Data?
        /// The body of `GET /prepared-runs`, or `nil` when its last good read is older.
        public let runSetJSON: Data?
    }

    private var nextRunsJSON: Data?
    private var nextRunsReadAtMs: Int64?
    private var runSetReadAtMs: Int64?
    /// The last good body of `GET /prepared-runs`.
    public private(set) var runSet: PreparedRunSetDocument?

    public init() {}

    /// Stores a new answer. The runs and routes in `unreadable` stay as the earlier answer has them.
    public mutating func readNextRuns(_ json: Data, atMs time: Int64, unreadable: UnreadablePlanItems = .init()) {
        nextRunsJSON = unreadable.complete(nextRuns: json, from: nextRunsJSON)
        nextRunsReadAtMs = time
    }

    /// Stores a new answer. The runs and routes in `unreadable` stay as the earlier answer has them.
    public mutating func readRunSet(_ document: PreparedRunSetDocument, atMs time: Int64, unreadable: UnreadablePlanItems = .init()) {
        runSet = unreadable.complete(document, from: runSet)
        runSetReadAtMs = time
    }

    /// The documents of the newest read, or `nil` before the first one. An older document stays on the phone.
    public var outgoing: Outgoing? {
        guard let newest = [nextRunsReadAtMs, runSetReadAtMs].compactMap({ $0 }).max() else { return nil }
        return Outgoing(
            readAtMs: newest,
            nextRunsJSON: nextRunsReadAtMs == newest ? nextRunsJSON : nil,
            runSetJSON: runSetReadAtMs == newest ? runSet?.contextJSON : nil
        )
    }
}
