import Foundation

/// One offer of a recording to the phone.
public struct RelayLedgerEntry: Codable, Hashable, Sendable {
    public var runId: String
    public var sha256: String
    public var offeredAtMs: Int64

    public init(runId: String, sha256: String, offeredAtMs: Int64) {
        self.runId = runId
        self.sha256 = sha256
        self.offeredAtMs = offeredAtMs
    }
}

/// The offers of the watch to the phone, in `relay-ledger.json` in the `UploadQueue/relayDirectory` of the queue.
///
/// The file must not be directly in the queue directory: `UploadQueue/pending()` takes each JSON file
/// there for an entry, and moves a file that is not an entry to the quarantine.
///
/// The ledger makes the watch offer a recording one time. The file holds identifiers and hashes only.
public struct RelayLedger: Codable, Hashable, Sendable {
    public static let fileName = "relay-ledger.json"

    public var entries: [RelayLedgerEntry]

    public init(entries: [RelayLedgerEntry] = []) {
        self.entries = entries
    }

    /// The ledger in `directory`. A missing or damaged file gives an empty ledger.
    public static func load(from directory: URL) -> RelayLedger {
        guard let data = try? Data(contentsOf: directory.appendingPathComponent(fileName)),
              let ledger = try? JSONDecoder().decode(RelayLedger.self, from: data)
        else { return RelayLedger() }
        return ledger
    }

    /// Writes the ledger atomically to `directory`, and creates the directory when it does not exist.
    /// Returns `false` when the write failed.
    @discardableResult
    public func save(to directory: URL) -> Bool {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let data = try? encoder.encode(self),
              (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil
        else { return false }
        return (try? data.write(to: directory.appendingPathComponent(Self.fileName), options: .atomic)) != nil
    }

    /// The offer of `runId` with `sha256`, or `nil`.
    public func offer(runId: String, sha256: String) -> RelayLedgerEntry? {
        entries.first { $0.runId == runId && $0.sha256 == sha256 }
    }

    /// Records an offer. An earlier offer of the same run goes away.
    public mutating func recordOffer(runId: String, sha256: String, nowMs: Int64) {
        entries.removeAll { $0.runId == runId }
        entries.append(RelayLedgerEntry(runId: runId, sha256: sha256, offeredAtMs: nowMs))
    }

    /// Removes the offers of runs that are no longer in the queue.
    public mutating func prune(keeping runIds: Set<String>) {
        entries.removeAll { !runIds.contains($0.runId) }
    }
}

/// The state of the direct upload of one queued recording, as the relay policy sees it.
public enum DirectUploadState: Hashable, Sendable {
    /// No direct upload ran yet, or it runs now.
    case waiting
    /// The direct upload failed with an error that a retry can fix.
    case retryableFailure
    /// The server refused the recording. A relay does not help.
    case refused
}

/// One queued recording for the relay decision.
public struct RelayCandidate: Hashable, Sendable {
    public var entry: UploadQueueEntry
    /// The time the recording entered the queue, or `nil` when the watch does not know it.
    public var queuedAtMs: Int64?
    public var direct: DirectUploadState

    public init(entry: UploadQueueEntry, queuedAtMs: Int64?, direct: DirectUploadState) {
        self.entry = entry
        self.queuedAtMs = queuedAtMs
        self.direct = direct
    }
}

/// The decisions of the watch for the recording relay of ADR 0006.
///
/// The direct upload stays the first path. The watch offers a recording to the phone when the direct
/// upload failed with a retryable error, or when the recording is 30 seconds in the queue.
public enum WatchRelayPolicy {
    /// The time in the queue after which the watch also offers a recording to the phone.
    public static let waitMs: Int64 = 30_000
    /// The time after which an offer without a receipt can go again.
    public static let reofferAfterMs: Int64 = 6 * 60 * 60 * 1000
    /// The shortest time between two progress notes of one transfer.
    public static let progressIntervalMs: Int64 = 2_000

    /// `true` when the watch offers `candidate` to the phone now.
    public static func shouldOffer(
        _ candidate: RelayCandidate,
        isPaired: Bool,
        hasCounterpart: Bool,
        ledger: RelayLedger,
        nowMs: Int64
    ) -> Bool {
        guard isPaired, hasCounterpart, candidate.direct != .refused else { return false }
        if let offer = ledger.offer(runId: candidate.entry.runId, sha256: candidate.entry.sha256),
           nowMs - offer.offeredAtMs < reofferAfterMs, nowMs >= offer.offeredAtMs {
            return false
        }
        if candidate.direct == .retryableFailure { return true }
        guard let queuedAtMs = candidate.queuedAtMs else { return false }
        return nowMs - queuedAtMs >= waitMs
    }

    /// The candidates to offer now, in queue order.
    public static func offers(
        _ candidates: [RelayCandidate],
        isPaired: Bool,
        hasCounterpart: Bool,
        ledger: RelayLedger,
        nowMs: Int64
    ) -> [UploadQueueEntry] {
        candidates
            .filter { shouldOffer($0, isPaired: isPaired, hasCounterpart: hasCounterpart, ledger: ledger, nowMs: nowMs) }
            .map(\.entry)
            .sorted { $0.sequence < $1.sequence }
    }

    /// The running transfers whose recording left the queue: the direct upload got its receipt first.
    public static func transfersToCancel(active: Set<String>, queued: Set<String>) -> Set<String> {
        active.subtracting(queued)
    }

    /// `true` when a progress note can go: no note yet, or the last one is 2 seconds old.
    public static func isProgressDue(lastNoteMs: Int64?, nowMs: Int64) -> Bool {
        guard let lastNoteMs else { return true }
        return nowMs - lastNoteMs >= progressIntervalMs || nowMs < lastNoteMs
    }
}

extension UploadQueue {
    /// The time the recording of `entry` entered the queue, in milliseconds since 1970, or `nil` when
    /// the file system gives no time.
    public func queuedAtMs(of entry: UploadQueueEntry) -> Int64? {
        guard Self.isSafe(runId: entry.runId) else { return nil }
        let url = directory.appendingPathComponent("\(entry.runId).\(Self.dataExtension)", isDirectory: false)
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let date = attributes[.modificationDate] as? Date
        else { return nil }
        return Int64(date.timeIntervalSince1970 * 1000)
    }
}
