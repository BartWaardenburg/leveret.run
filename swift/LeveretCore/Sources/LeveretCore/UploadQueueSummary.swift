import Foundation

/// The upload queue of the paired account as the watch shows it: the waiting runs, their size, and the last try.
public struct UploadQueueSummary: Hashable, Sendable {
    /// The number of runs of the paired account that wait: in the queue, or in memory until the disk has space.
    public let waitingCount: Int
    /// The size of the waiting recordings in bytes.
    public let byteCount: Int
    /// The start of the last upload pass, or `nil` before the first pass.
    public let lastAttempt: Date?
    /// The number of recordings in the queues of other accounts. The paired account cannot upload them.
    public let otherAccountCount: Int

    public init(waitingCount: Int, byteCount: Int, lastAttempt: Date?, otherAccountCount: Int) {
        self.waitingCount = max(waitingCount, 0)
        self.byteCount = max(byteCount, 0)
        self.lastAttempt = lastAttempt
        self.otherAccountCount = max(otherAccountCount, 0)
    }

    /// Creates the summary of the `entries` of the queue of the paired account, with the sizes that the entries store.
    public init(entries: [UploadQueueEntry], lastAttempt: Date?, otherAccountCount: Int) {
        self.init(
            waitingCount: entries.count,
            byteCount: entries.reduce(0) { $0 + max($1.byteCount, 0) },
            lastAttempt: lastAttempt,
            otherAccountCount: otherAccountCount
        )
    }

    /// Creates the summary of the `entries` of `queue`, with the size of each recording on disk.
    ///
    /// An entry without a readable file size counts with the size that the entry stores. `heldByteCounts` has the size
    /// of each run of this account that the disk refused and that the watch still holds in memory.
    public init(entries: [UploadQueueEntry], in queue: UploadQueue, heldByteCounts: [Int] = [], lastAttempt: Date?, otherAccountCount: Int) {
        self.init(
            waitingCount: entries.count + heldByteCounts.count,
            byteCount: entries.reduce(0) { $0 + max(queue.storedByteCount(of: $1), 0) } + heldByteCounts.reduce(0, +),
            lastAttempt: lastAttempt,
            otherAccountCount: otherAccountCount
        )
    }

    /// `true` when no run of the paired account waits.
    public var isSynced: Bool { waitingCount == 0 }

    /// The value of the uploads row in the settings: `3 waiting`, `2 runs wait for their account` or `All synced`.
    public var settingsValue: String {
        isSynced ? accountText ?? "All synced" : "\(waitingCount) waiting"
    }

    /// The header of the upload queue screen, such as `3 waiting, 1.2 MB, last try 14:05`.
    ///
    /// The last try shows only after the first upload pass. An empty queue gives `All synced`,
    /// or the line for the recordings of other accounts.
    public func header(timeZone: TimeZone = .current) -> String {
        guard !isSynced else { return settingsValue }
        var parts = headerFields
        if let lastAttempt {
            parts.append("last try \(Self.clock(lastAttempt, timeZone: timeZone))")
        }
        return parts.joined(separator: ", ")
    }

    /// The count and the size of the header as separate fields, such as `3 waiting` and `1.2 MB`.
    ///
    /// An empty queue gives one field that says so. It names only the runs of this account while recordings of other
    /// accounts wait.
    public var headerFields: [String] {
        guard isSynced else { return ["\(waitingCount) waiting", Self.size(byteCount)] }
        return [otherAccountCount == 0 ? "All synced" : "Your runs are synced"]
    }

    /// The last upload pass, such as `Last try 14:05`, or `nil` for an empty queue or before the first pass.
    public func lastTryText(timeZone: TimeZone = .current) -> String? {
        guard !isSynced, let lastAttempt else { return nil }
        return "Last try \(Self.clock(lastAttempt, timeZone: timeZone))"
    }

    /// The line for the recordings of other accounts, such as `2 runs wait for their account`, or `nil` without them.
    public var accountText: String? {
        switch otherAccountCount {
        case 0: return nil
        case 1: return "1 run waits for its account"
        default: return "\(otherAccountCount) runs wait for their account"
        }
    }

    /// The state of a watch whose session ended, such as `Signed out, 2 runs wait`.
    public var sessionEndedText: String {
        switch waitingCount {
        case 0: return "Signed out"
        case 1: return "Signed out, 1 run waits"
        default: return "Signed out, \(waitingCount) runs wait"
        }
    }

    /// What an unpairing does to the waiting recordings, or `nil` when no recording waits.
    public var unpairText: String? {
        switch waitingCount {
        case 0: return nil
        case 1: return "1 run waits. It stays on this watch until you pair the same account again."
        default: return "\(waitingCount) runs wait. They stay on this watch until you pair the same account again."
        }
    }

    /// A size in megabytes with one decimal, such as `1.2 MB`, or in whole kilobytes under 0.1 MB, such as `46 KB`.
    ///
    /// One megabyte is 1,000,000 bytes. A recording is never 0 KB.
    public static func size(_ bytes: Int) -> String {
        guard bytes < 100_000 else { return String(format: "%.1f MB", Double(bytes) / 1_000_000) }
        return "\(bytes > 0 ? max(1, Int((Double(bytes) / 1000).rounded())) : 0) KB"
    }

    /// The runs that the watch holds in memory because the disk refused them, such as `1 run waits for space`, or `nil` without them.
    public static func spaceText(heldCount: Int) -> String? {
        switch heldCount {
        case ...0: nil
        case 1: "1 run waits for space"
        default: "\(heldCount) runs wait for space"
        }
    }

    /// The hour and the minute of `date` in `timeZone`, such as `07:05`.
    static func clock(_ date: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}

extension UploadQueue {
    /// Counts the runs of other accounts under `root`: the recordings in their queues, and the runs that stopped
    /// without a finish and hold a sample.
    ///
    /// The count does not repair or move a file, so it never changes the queue of another account. Without `owner`, the count includes every queue under `root`.
    public static func otherAccountRecordingCount(root: URL, excludingOwner owner: String?) -> Int {
        let excluded = owner.map { "owner-\(SHA256.hex(Data($0.utf8)))" }
        let manager = FileManager.default
        guard let names = try? manager.contentsOfDirectory(atPath: root.path) else { return 0 }
        var count = 0
        for name in names where name.hasPrefix("owner-") && name != excluded {
            let directory = root.appendingPathComponent(name, isDirectory: true)
            let files = (try? manager.contentsOfDirectory(atPath: directory.path)) ?? []
            let queued = files.filter { $0.hasSuffix(".\(dataExtension)") && !$0.hasPrefix(".") }
                .map { String($0.dropLast(dataExtension.count + 1)) }
            let journals = directory.appendingPathComponent(journalDirectoryName, isDirectory: true)
            // A crash between the enqueue and the removal of the journal leaves both files of one run.
            count += Set(queued).union(RunJournal.runIdsWithSamples(in: journals)).count
        }
        return count
    }
}
