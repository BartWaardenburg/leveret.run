import Foundation

/// One edit of the plan: the operations that the server takes together, and the action that follows them.
///
/// A swap has two operations. They stay one unit, so a retry never sends only half of a swap.
public struct PlanWrite: Hashable, Sendable {
    /// The action after the server stored the write, also when a retry stored it.
    public enum FollowUp: Hashable, Sendable {
        case none
        /// Read the account again. The summary of a linked recording names its scheduled run.
        case refresh
        /// Close the sheet that asked for the write.
        case closeSheet(UUID)
    }

    public let operations: [ScheduledRunOperation]
    public let followUp: FollowUp
    /// The only day on which the write makes sense, or `nil` for a write that waits as long as it needs.
    ///
    /// A workout that the runner adds for today has this day. After it, nobody wants the run any more.
    public let onlyOn: String?

    public init(_ operations: [ScheduledRunOperation], then followUp: FollowUp = .none, onlyOn: String? = nil) {
        self.operations = operations
        self.followUp = followUp
        self.onlyOn = onlyOn
    }

    public var runIds: Set<String> { Set(operations.map(\.id)) }

    func changes(day: String) -> Bool {
        operations.contains { if case let .put(_, write) = $0 { write.date == day } else { false } }
    }
}

/// A workout that the runner picks for a day in one open sheet.
///
/// The identifier of the new run follows from the sheet and the day. A second Add of the sheet then writes the same
/// run, also with another workout and also when the answer to the first Add was lost.
public struct PlanPick: Hashable, Sendable {
    public let sheet: UUID
    public let date: String
    public let source: WorkoutSource

    public init(sheet: UUID, date: String, source: WorkoutSource) {
        self.sheet = sheet
        self.date = date
        self.source = source
    }

    public var runId: String {
        String(SHA256.hex(Data("\(sheet.uuidString) \(date)".utf8)).prefix(32))
    }
}

/// The writes of the plan that wait for the server, and the writes that failed.
///
/// A failed write stays until the server stores it, the runner dismisses it, or a newer edit of one of its runs
/// replaces it.
public struct PlanWriteQueue: Hashable, Sendable {
    private struct InFlight: Hashable, Sendable {
        let write: PlanWrite
        /// `true` after the phone took a read of the schedule during the write.
        var sawRead = false
    }

    private var inFlight: [InFlight] = []
    public private(set) var failed: [PlanWrite] = []

    public init() {}

    /// The runs of the writes that wait for the server.
    public var runIds: Set<String> { Set(inFlight.flatMap(\.write.runIds)) }

    /// `true` while a write waits for the server.
    public var isSending: Bool { !inFlight.isEmpty }

    /// `true` when the server has each edit of this phone.
    public var isEmpty: Bool { inFlight.isEmpty && failed.isEmpty }

    /// `true` while a write that puts a run on `day` waits for the server.
    public func isWriting(on day: String) -> Bool { inFlight.contains { $0.write.changes(day: day) } }

    /// The identifier of the new run that a failed write puts on `day`, or `nil`. The server can have this run.
    public func unconfirmedRun(on day: String) -> String? {
        failed.lazy.flatMap(\.operations).compactMap { operation -> String? in
            guard case let .put(id, write) = operation, write.baseRevision == nil, write.date == day else { return nil }
            return id
        }.first
    }

    /// Starts a write. Returns `false` when a write of one of its runs already waits for the server.
    public mutating func start(_ write: PlanWrite) -> Bool {
        guard !write.operations.isEmpty, runIds.isDisjoint(with: write.runIds) else { return false }
        failed.removeAll { !$0.runIds.isDisjoint(with: write.runIds) }
        inFlight.append(InFlight(write: write))
        return true
    }

    /// Records that the phone took a read of the schedule.
    public mutating func recordRead() {
        for index in inFlight.indices { inFlight[index].sawRead = true }
    }

    /// Ends a write. `keepsForRetry` is `true` when the server did not take it and a repeat can help.
    ///
    /// Returns `true` when the phone took a read during the write. The order of the read and the write on the server
    /// is then not known, so the caller reads the schedule again.
    @discardableResult
    public mutating func finish(_ write: PlanWrite, keepsForRetry: Bool = false) -> Bool {
        guard let index = inFlight.firstIndex(where: { $0.write == write }) else { return false }
        let ended = inFlight.remove(at: index)
        if keepsForRetry { failed.append(write) }
        return ended.sawRead
    }

    public mutating func dismissFailed() {
        failed = []
    }

    /// Drops the failed writes whose only day is before `today`. Returns `true` when it dropped one.
    ///
    /// The server can have a dropped write whose answer was lost, so the caller reads the schedule again.
    public mutating func dropFailed(before today: String) -> Bool {
        let count = failed.count
        failed.removeAll { $0.onlyOn.map { $0 < today } ?? false }
        return failed.count < count
    }

    /// Starts a session. A new session of the same account keeps its failed writes.
    ///
    /// The answers of the writes in flight are lost with the old session, so these writes count as failed. A repeat
    /// of a write that the server stored changes nothing.
    public mutating func beginSession(sameAccount: Bool) {
        failed = sameAccount ? failed + inFlight.map(\.write) : []
        inFlight = []
    }
}

/// The rules for the edits of the plan and the reads that they need.
public enum PlanEditRules {
    /// The largest number of reads in a row for one request of the runner.
    public static let maximumReads = 5

    /// `true` when the phone can change a document of the plan: in the demo, or with a connection after a good read.
    public static func canEdit(isDemo: Bool, isLoaded: Bool, isConnected: Bool) -> Bool {
        isDemo || (isLoaded && isConnected)
    }

    /// `true` when the phone reads the schedule again, because a write overtook the last read.
    ///
    /// After a conflict or a deleted route, the runs on the phone are known to be old. Then a covered week is not enough.
    public static func readsAgain(afterReads reads: Int, overtaken: Bool, hasShownWeek: Bool, needsNewRuns: Bool) -> Bool {
        overtaken && reads < maximumReads && (needsNewRuns || !hasShownWeek)
    }
}
