import Foundation

/// A failed operation of an ``UploadQueue``.
public enum UploadQueueError: Error, Equatable, Sendable {
    /// The run identifier is not a safe file name.
    case invalidRunId(String)
    /// The SHA-256 is not 64 lowercase hexadecimal characters.
    case invalidSha256(String)
    /// The SHA-256 of the recording bytes is not the declared SHA-256.
    case hashMismatch(declared: String, actual: String)
    /// The queue already holds a different recording for this run.
    case conflict(runId: String, queuedSha256: String)
    /// The queue holds no recording for this run.
    case notFound(String)
    /// The stored recording no longer matches its SHA-256.
    case corrupt(String)
    /// The owner of a queue is empty.
    case invalidOwner
    /// A file operation failed.
    case storage(operation: String, message: String)
}

/// One recording that waits for upload.
public struct UploadQueueEntry: Codable, Hashable, Sendable {
    public let runId: String
    public let sha256: String
    /// The order of the entry in the queue. A later entry has a higher number.
    public let sequence: Int
    /// The size of the recording in bytes.
    public let byteCount: Int

    public init(runId: String, sha256: String, sequence: Int, byteCount: Int) {
        self.runId = runId
        self.sha256 = sha256
        self.sequence = sequence
        self.byteCount = byteCount
    }
}

/// A queue of finished recordings on disk that survives a restart of the application.
///
/// Each entry is two files in ``directory``: `<runId>.lvrr` with the recording bytes and
/// `<runId>.json` with the ``UploadQueueEntry``. The queue writes the bytes first and the entry
/// last, both atomically. A crash between the two writes leaves a recording without an entry.
/// ``pending()`` recovers such a recording, and moves an entry that it cannot read to the
/// ``quarantineDirectory``, so one damaged file does not hide the other recordings.
///
/// Each account has its own queue: ``forOwner(_:root:)`` gives a separate directory per owner,
/// so a pairing with another account never sees, and never uploads, the recordings of the first.
///
/// Upload is idempotent on the server, so the caller can retry an entry until it gets a receipt.
/// The caller removes the entry with ``acknowledge(_:receiptRunId:receiptSha256:)`` only after a
/// receipt for the same run and the same SHA-256.
/// One owner at a time must use a directory: the queue does not lock its files.
public struct UploadQueue: Sendable {
    public let directory: URL

    /// The file extension of a recording in the queue.
    static let dataExtension = "lvrr"
    static let journalDirectoryName = "journal"
    private static let entryExtension = "json"
    private static let maxRunIdLength = 128

    /// The directory of the files that the queue cannot read. The queue never uploads or deletes them.
    public var quarantineDirectory: URL {
        directory.appendingPathComponent("quarantine", isDirectory: true)
    }

    /// The directory of the ``RunJournal`` files of the runs of this queue. ``RunJournal/recover(in:into:)``
    /// turns them into entries of this queue.
    public var journalDirectory: URL {
        directory.appendingPathComponent(Self.journalDirectoryName, isDirectory: true)
    }

    /// The directory of the relay ledger of this queue. The queue reads only the files directly in
    /// ``directory``, so ``pending()`` never takes a file of this directory for an entry.
    public var relayDirectory: URL {
        directory.appendingPathComponent("relay", isDirectory: true)
    }

    /// Opens the queue of `owner`, an account identifier, in its own directory under `root`.
    public static func forOwner(_ owner: String, root: URL) throws(UploadQueueError) -> UploadQueue {
        guard !owner.isEmpty else { throw .invalidOwner }
        let name = "owner-\(SHA256.hex(Data(owner.utf8)))"
        return UploadQueue(directory: root.appendingPathComponent(name, isDirectory: true))
    }

    /// Opens the queue in `directory`, and creates the directory when the disk allows it.
    ///
    /// ``enqueue(runId:sha256:recording:)`` creates a directory that is not there yet. So a full disk never refuses the
    /// queue itself, and a run can keep its recording until the disk has space.
    public init(directory: URL) {
        self.directory = directory
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    /// Adds a recording to the queue and returns its entry.
    ///
    /// When the queue already has the same recording for `runId`, it returns that entry and writes nothing.
    @discardableResult
    public func enqueue(runId: String, sha256: String, recording: Data) throws(UploadQueueError) -> UploadQueueEntry {
        try Self.validate(runId: runId)
        try Self.validate(sha256: sha256)
        let actual = SHA256.hex(recording)
        guard actual == sha256 else {
            throw .hashMismatch(declared: sha256, actual: actual)
        }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            throw .storage(operation: "createDirectory", message: error.localizedDescription)
        }
        let queued = try pending()
        switch load(runId: runId) {
        case let .entry(existing):
            guard existing.sha256 == sha256 else {
                throw .conflict(runId: runId, queuedSha256: existing.sha256)
            }
            return existing
        case .corrupt:
            try quarantine(runId: runId)
        case .missing:
            break
        }

        let next = (queued.map(\.sequence).max() ?? 0) + 1
        let entry = UploadQueueEntry(runId: runId, sha256: sha256, sequence: next, byteCount: recording.count)
        let entryData: Data
        do {
            entryData = try JSONEncoder().encode(entry)
        } catch {
            throw .storage(operation: "encodeEntry", message: error.localizedDescription)
        }
        try write(recording, to: dataURL(runId), operation: "writeRecording")
        try write(entryData, to: entryURL(runId), operation: "writeEntry")
        return entry
    }

    /// Returns the complete entries in queue order.
    ///
    /// An entry file that does not decode, or that has no recording, goes to the
    /// ``quarantineDirectory``. A recording without an entry file gets a new entry at the end
    /// of the queue. Only a failure to list ``directory`` throws.
    public func pending() throws(UploadQueueError) -> [UploadQueueEntry] {
        let names = try listNames()
        let entryIds = Set(names.compactMap { Self.runId(fileName: $0, fileExtension: Self.entryExtension) })
        let dataIds = Set(names.compactMap { Self.runId(fileName: $0, fileExtension: Self.dataExtension) })
        var entries: [UploadQueueEntry] = []
        for runId in entryIds.sorted() {
            switch load(runId: runId) {
            case let .entry(entry):
                entries.append(entry)
            case .corrupt, .missing:
                try? quarantine(runId: runId)
            }
        }
        var next = (entries.map(\.sequence).max() ?? 0) + 1
        for runId in dataIds.subtracting(entryIds).sorted() {
            if let recovered = try? recoverOrphan(runId: runId, sequence: next) {
                entries.append(recovered)
                next += 1
            } else {
                try? quarantine(runId: runId)
            }
        }
        return entries.sorted { $0.sequence < $1.sequence }
    }

    /// Returns the names of the files in the ``quarantineDirectory``.
    public func quarantinedFileNames() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: quarantineDirectory.path)) ?? []).sorted()
    }

    /// Returns the recording bytes of `runId` after a check of their SHA-256.
    public func recording(runId: String) throws(UploadQueueError) -> Data {
        try Self.validate(runId: runId)
        guard case let .entry(entry) = load(runId: runId) else { throw .notFound(runId) }
        let data: Data
        do {
            data = try Data(contentsOf: dataURL(runId))
        } catch {
            throw .corrupt(runId)
        }
        guard SHA256.hex(data) == entry.sha256 else { throw .corrupt(runId) }
        return data
    }

    /// Removes the entry of `runId` after the server acknowledged the upload of `sha256`.
    ///
    /// A call for an entry that is not in the queue does nothing, so a repeated acknowledgement is safe.
    /// A call with a different SHA-256 keeps the entry and throws ``UploadQueueError/conflict(runId:queuedSha256:)``.
    public func acknowledge(runId: String, sha256: String) throws(UploadQueueError) {
        try Self.validate(runId: runId)
        guard case let .entry(entry) = load(runId: runId) else { return }
        guard entry.sha256 == sha256 else {
            throw .conflict(runId: runId, queuedSha256: entry.sha256)
        }
        try remove(entryURL(runId))
        try remove(dataURL(runId))
    }

    /// Removes `entry` after an upload receipt, but only when the receipt names the same run and
    /// the same SHA-256. Returns `false` and keeps the entry when the receipt is for other data.
    public func acknowledge(
        _ entry: UploadQueueEntry,
        receiptRunId: String,
        receiptSha256: String
    ) throws(UploadQueueError) -> Bool {
        guard receiptRunId == entry.runId, receiptSha256 == entry.sha256 else { return false }
        try acknowledge(runId: entry.runId, sha256: entry.sha256)
        return true
    }

    /// Returns `true` when `runId` is safe as a file name: 1 to 128 letters, digits, `-`, `_` or `.`, and no leading dot.
    public static func isSafe(runId: String) -> Bool {
        (try? validate(runId: runId)) != nil
    }

    /// The state of the entry file of one run.
    private enum Loaded {
        /// The run has no entry file.
        case missing
        /// The entry file does not decode, names another run, or has no recording.
        case corrupt
        case entry(UploadQueueEntry)
    }

    private func load(runId: String) -> Loaded {
        let url = entryURL(runId)
        guard FileManager.default.fileExists(atPath: url.path) else { return .missing }
        guard FileManager.default.fileExists(atPath: dataURL(runId).path),
              let data = try? Data(contentsOf: url),
              let entry = try? JSONDecoder().decode(UploadQueueEntry.self, from: data),
              entry.runId == runId,
              (try? Self.validate(sha256: entry.sha256)) != nil
        else { return .corrupt }
        return .entry(entry)
    }

    /// Writes a new entry for a recording whose entry write did not happen.
    private func recoverOrphan(runId: String, sequence: Int) throws(UploadQueueError) -> UploadQueueEntry {
        let data: Data
        do {
            data = try Data(contentsOf: dataURL(runId))
        } catch {
            throw .corrupt(runId)
        }
        let entry = UploadQueueEntry(runId: runId, sha256: SHA256.hex(data), sequence: sequence, byteCount: data.count)
        let entryData: Data
        do {
            entryData = try JSONEncoder().encode(entry)
        } catch {
            throw .storage(operation: "encodeEntry", message: error.localizedDescription)
        }
        try write(entryData, to: entryURL(runId), operation: "writeEntry")
        return entry
    }

    /// Moves the files of `runId` to the quarantine directory. A file name that is already there gets a suffix.
    private func quarantine(runId: String) throws(UploadQueueError) {
        do {
            try FileManager.default.createDirectory(at: quarantineDirectory, withIntermediateDirectories: true)
            for url in [entryURL(runId), dataURL(runId)] where FileManager.default.fileExists(atPath: url.path) {
                var target = quarantineDirectory.appendingPathComponent(url.lastPathComponent)
                if FileManager.default.fileExists(atPath: target.path) {
                    target = quarantineDirectory.appendingPathComponent("\(UUID().uuidString)-\(url.lastPathComponent)")
                }
                try FileManager.default.moveItem(at: url, to: target)
            }
        } catch {
            throw .storage(operation: "quarantine", message: error.localizedDescription)
        }
    }

    /// The names of the files in ``directory``. A queue without its directory is empty.
    private func listNames() throws(UploadQueueError) -> [String] {
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        do {
            return try FileManager.default.contentsOfDirectory(atPath: directory.path)
        } catch {
            throw .storage(operation: "listDirectory", message: error.localizedDescription)
        }
    }

    /// Returns the run identifier of a queue file name with `fileExtension`, or `nil` for another file.
    private static func runId(fileName: String, fileExtension: String) -> String? {
        guard fileName.hasSuffix(".\(fileExtension)") else { return nil }
        let runId = String(fileName.dropLast(fileExtension.count + 1))
        return isSafe(runId: runId) ? runId : nil
    }

    /// Returns the size of the recording of `entry` on disk in bytes.
    ///
    /// When the file system gives no size, the result is the ``UploadQueueEntry/byteCount`` of the entry.
    public func storedByteCount(of entry: UploadQueueEntry) -> Int {
        guard Self.isSafe(runId: entry.runId),
              let attributes = try? FileManager.default.attributesOfItem(atPath: dataURL(entry.runId).path),
              let size = attributes[.size] as? NSNumber
        else { return entry.byteCount }
        return size.intValue
    }

    /// The start of the recorded run of `entry`, or `nil` for a recording that does not decode.
    public func start(of entry: UploadQueueEntry) -> RecordingCodec.Start? {
        Self.isSafe(runId: entry.runId) ? RecordingCodec.start(ofFileAt: dataURL(entry.runId)) : nil
    }

    private func dataURL(_ runId: String) -> URL {
        directory.appendingPathComponent("\(runId).\(Self.dataExtension)", isDirectory: false)
    }

    private func entryURL(_ runId: String) -> URL {
        directory.appendingPathComponent("\(runId).\(Self.entryExtension)", isDirectory: false)
    }

    private func write(_ data: Data, to url: URL, operation: String) throws(UploadQueueError) {
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            throw .storage(operation: operation, message: error.localizedDescription)
        }
    }

    private func remove(_ url: URL) throws(UploadQueueError) {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        do {
            try FileManager.default.removeItem(at: url)
        } catch {
            throw .storage(operation: "remove", message: error.localizedDescription)
        }
    }

    private static func validate(runId: String) throws(UploadQueueError) {
        let allowed = runId.unicodeScalars.allSatisfy { scalar in
            switch scalar {
            case "a"..."z", "A"..."Z", "0"..."9", "-", "_", ".": return true
            default: return false
            }
        }
        guard !runId.isEmpty, runId.count <= maxRunIdLength, allowed, !runId.hasPrefix(".") else {
            throw .invalidRunId(runId)
        }
    }

    private static func validate(sha256: String) throws(UploadQueueError) {
        let hex = sha256.unicodeScalars.allSatisfy { scalar in
            switch scalar {
            case "a"..."f", "0"..."9": return true
            default: return false
            }
        }
        guard sha256.count == 64, hex else { throw .invalidSha256(sha256) }
    }
}
