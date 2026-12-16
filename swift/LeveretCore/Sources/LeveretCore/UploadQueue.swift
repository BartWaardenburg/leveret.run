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
/// last, both atomically, so a crash between the two writes leaves no entry.
/// ``pending()`` lists only complete entries.
///
/// Upload is idempotent on the server, so the caller can retry an entry until it gets a receipt.
/// The caller removes the entry with ``acknowledge(runId:sha256:)`` only after that receipt.
/// One owner at a time must use a directory: the queue does not lock its files.
public struct UploadQueue: Sendable {
    public let directory: URL

    private static let dataExtension = "lvrr"
    private static let entryExtension = "json"
    private static let maxRunIdLength = 128

    /// Opens the queue in `directory`, and creates the directory when it does not exist.
    public init(directory: URL) throws(UploadQueueError) {
        self.directory = directory
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            throw .storage(operation: "createDirectory", message: error.localizedDescription)
        }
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
        if let existing = try entry(runId: runId) {
            guard existing.sha256 == sha256 else {
                throw .conflict(runId: runId, queuedSha256: existing.sha256)
            }
            return existing
        }

        let next = (try pending().map(\.sequence).max() ?? 0) + 1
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
    public func pending() throws(UploadQueueError) -> [UploadQueueEntry] {
        let names: [String]
        do {
            names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        } catch {
            throw .storage(operation: "listDirectory", message: error.localizedDescription)
        }
        var entries: [UploadQueueEntry] = []
        for name in names where name.hasSuffix(".\(Self.entryExtension)") {
            let runId = String(name.dropLast(Self.entryExtension.count + 1))
            guard (try? Self.validate(runId: runId)) != nil, let entry = try entry(runId: runId) else { continue }
            entries.append(entry)
        }
        return entries.sorted { $0.sequence < $1.sequence }
    }

    /// Returns the recording bytes of `runId` after a check of their SHA-256.
    public func recording(runId: String) throws(UploadQueueError) -> Data {
        guard let entry = try entry(runId: runId) else { throw .notFound(runId) }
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
        guard let entry = try entry(runId: runId) else { return }
        guard entry.sha256 == sha256 else {
            throw .conflict(runId: runId, queuedSha256: entry.sha256)
        }
        try remove(entryURL(runId))
        try remove(dataURL(runId))
    }

    /// Returns `true` when `runId` is safe as a file name: 1 to 128 letters, digits, `-`, `_` or `.`, and no leading dot.
    public static func isSafe(runId: String) -> Bool {
        (try? validate(runId: runId)) != nil
    }

    private func entry(runId: String) throws(UploadQueueError) -> UploadQueueEntry? {
        try Self.validate(runId: runId)
        let url = entryURL(runId)
        guard FileManager.default.fileExists(atPath: url.path),
              FileManager.default.fileExists(atPath: dataURL(runId).path)
        else { return nil }
        let entry: UploadQueueEntry
        do {
            entry = try JSONDecoder().decode(UploadQueueEntry.self, from: Data(contentsOf: url))
        } catch {
            throw .corrupt(runId)
        }
        guard entry.runId == runId else { throw .corrupt(runId) }
        return entry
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
