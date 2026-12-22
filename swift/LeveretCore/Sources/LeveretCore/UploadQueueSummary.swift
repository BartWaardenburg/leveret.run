import Foundation

/// The upload queue of the paired account as the watch shows it: the waiting runs, their size, and the last try.
public struct UploadQueueSummary: Hashable, Sendable {
    /// The number of runs that wait in the queue of the paired account.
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
    /// An entry without a readable file size counts with the size that the entry stores.
    public init(entries: [UploadQueueEntry], in queue: UploadQueue, lastAttempt: Date?, otherAccountCount: Int) {
        self.init(
            waitingCount: entries.count,
            byteCount: entries.reduce(0) { $0 + max(queue.storedByteCount(of: $1), 0) },
            lastAttempt: lastAttempt,
            otherAccountCount: otherAccountCount
        )
    }

    /// `true` when the queue of the paired account is empty.
    public var isSynced: Bool { waitingCount == 0 }

    /// The value of the uploads row in the settings: `3 waiting` or `All synced`.
    public var settingsValue: String {
        isSynced ? "All synced" : "\(waitingCount) waiting"
    }

    /// The header of the upload queue screen, such as `3 waiting, 1.2 MB, last try 14:05`.
    ///
    /// The last try shows only after the first upload pass. An empty queue gives `All synced`.
    public func header(timeZone: TimeZone = .current) -> String {
        guard !isSynced else { return "All synced" }
        var parts = headerFields
        if let lastAttempt {
            parts.append("last try \(Self.clock(lastAttempt, timeZone: timeZone))")
        }
        return parts.joined(separator: ", ")
    }

    /// The count and the size of the header as separate fields, such as `3 waiting` and `1.2 MB`.
    ///
    /// An empty queue gives the single field `All synced`.
    public var headerFields: [String] {
        isSynced ? ["All synced"] : ["\(waitingCount) waiting", Self.megabytes(byteCount)]
    }

    /// The last upload pass, such as `Last try 14:05`, or `nil` for an empty queue or before the first pass.
    public func lastTryText(timeZone: TimeZone = .current) -> String? {
        guard !isSynced, let lastAttempt else { return nil }
        return "Last try \(Self.clock(lastAttempt, timeZone: timeZone))"
    }

    /// The line for the recordings of other accounts, such as `2 runs need account`, or `nil` without them.
    public var accountText: String? {
        switch otherAccountCount {
        case 0: return nil
        case 1: return "1 run needs account"
        default: return "\(otherAccountCount) runs need account"
        }
    }

    /// A size in megabytes with one decimal, such as `1.2 MB`. One megabyte is 1,000,000 bytes.
    public static func megabytes(_ bytes: Int) -> String {
        String(format: "%.1f MB", Double(max(bytes, 0)) / 1_000_000)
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
    /// Counts the recordings in the queues of other accounts under `root`.
    ///
    /// The count reads the file names only. It does not repair or move a file, so it never changes the
    /// queue of another account. Without `owner`, the count includes every queue under `root`.
    public static func otherAccountRecordingCount(root: URL, excludingOwner owner: String?) -> Int {
        let excluded = owner.map { "owner-\(SHA256.hex(Data($0.utf8)))" }
        let manager = FileManager.default
        guard let names = try? manager.contentsOfDirectory(atPath: root.path) else { return 0 }
        var count = 0
        for name in names where name.hasPrefix("owner-") && name != excluded {
            let directory = root.appendingPathComponent(name, isDirectory: true)
            let files = (try? manager.contentsOfDirectory(atPath: directory.path)) ?? []
            count += files.filter { $0.hasSuffix(".\(dataExtension)") && !$0.hasPrefix(".") }.count
        }
        return count
    }
}
