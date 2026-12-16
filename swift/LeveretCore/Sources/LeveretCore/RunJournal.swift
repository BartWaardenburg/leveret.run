import Foundation

/// A failed operation of a ``RunJournal``.
public enum RunJournalError: Error, Equatable, Sendable {
    /// The run identifier is not a safe file name.
    case invalidRunId(String)
    /// A file operation failed.
    case storage(operation: String, message: String)
}

/// The result of the recovery of one journal.
public enum RunJournalRecovery: Equatable, Sendable {
    /// The journal became a recording in the upload queue, and the journal file is gone.
    case queued(runId: String)
    /// The journal had no sample, so the recovery removed it.
    case empty(runId: String)
    /// The journal or the queue failed. The journal file stays for a later attempt.
    case failed(fileName: String, reason: String)
}

/// A journal on disk of one run in progress, so a crash of the application loses no sample.
///
/// The journal is a file of JSON lines in ``directory``: the first line holds the identity and
/// the steps of the run, and each next line holds one ``WatchRunSample``. ``recover(in:into:)``
/// replays the samples through a new ``WatchRunRecorder``. The recorder is deterministic, so
/// the replay gives the same recording as the run. A line that does not decode, such as a
/// line that a crash cut short, is skipped.
public final class RunJournal {
    /// The file extension of a journal.
    public static let fileExtension = "journal"
    /// The journal flushes the file to storage after this number of samples.
    private static let syncInterval = 10

    public let url: URL
    private let handle: FileHandle
    private var unsyncedLines = 0

    private struct Header: Codable {
        let version: Int
        let identity: WatchRunIdentity
        let steps: [PreparedStep]
    }

    private init(url: URL, handle: FileHandle) {
        self.url = url
        self.handle = handle
    }

    deinit {
        try? handle.close()
    }

    /// Creates the journal of a run in `directory`, writes its header and flushes it to storage.
    public static func start(
        directory: URL,
        identity: WatchRunIdentity,
        steps: [PreparedStep]
    ) throws(RunJournalError) -> RunJournal {
        guard UploadQueue.isSafe(runId: identity.runId) else { throw .invalidRunId(identity.runId) }
        let url = directory.appendingPathComponent("\(identity.runId).\(fileExtension)", isDirectory: false)
        let line = try encodeLine(Header(version: 1, identity: identity, steps: steps))
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try line.write(to: url, options: .atomic)
            let handle = try FileHandle(forWritingTo: url)
            try handle.seekToEnd()
            try handle.synchronize()
            return RunJournal(url: url, handle: handle)
        } catch {
            throw .storage(operation: "start", message: error.localizedDescription)
        }
    }

    /// Appends one sample to the journal.
    public func append(_ sample: WatchRunSample) throws(RunJournalError) {
        let line = try Self.encodeLine(sample)
        do {
            try handle.write(contentsOf: line)
            unsyncedLines += 1
            if unsyncedLines >= Self.syncInterval {
                try handle.synchronize()
                unsyncedLines = 0
            }
        } catch {
            throw .storage(operation: "append", message: error.localizedDescription)
        }
    }

    /// Closes and removes the journal, after the recording is safe in the upload queue.
    public func discard() {
        try? handle.close()
        try? FileManager.default.removeItem(at: url)
    }

    /// Turns each journal in `directory` into a recording in `queue`, and removes each journal
    /// that the queue accepted. Call it at launch, before a new run starts.
    @discardableResult
    public static func recover(in directory: URL, into queue: UploadQueue) -> [RunJournalRecovery] {
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [])
            .filter { $0.hasSuffix(".\(fileExtension)") }
            .sorted()
        return names.map { name in
            recoverFile(directory.appendingPathComponent(name, isDirectory: false), into: queue)
        }
    }

    private static func recoverFile(_ url: URL, into queue: UploadQueue) -> RunJournalRecovery {
        let name = url.lastPathComponent
        guard let data = try? Data(contentsOf: url) else {
            return .failed(fileName: name, reason: "The journal is not readable.")
        }
        let lines = data.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: true)
        let decoder = makeDecoder()
        guard let first = lines.first, let header = try? decoder.decode(Header.self, from: Data(first)) else {
            return .failed(fileName: name, reason: "The journal has no header.")
        }
        var recorder = WatchRunRecorder(identity: header.identity, steps: header.steps)
        for line in lines.dropFirst() {
            guard let sample = try? decoder.decode(WatchRunSample.self, from: Data(line)) else { continue }
            recorder.record(sample)
        }
        let runId = header.identity.runId
        guard recorder.sampleCount > 0 else {
            try? FileManager.default.removeItem(at: url)
            return .empty(runId: runId)
        }
        do {
            let finished = try recorder.finish()
            try queue.enqueue(runId: runId, sha256: finished.sha256, recording: finished.data)
        } catch {
            return .failed(fileName: name, reason: String(describing: error))
        }
        try? FileManager.default.removeItem(at: url)
        return .queued(runId: runId)
    }

    private static func encodeLine(_ value: some Encodable) throws(RunJournalError) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.nonConformingFloatEncodingStrategy = .convertToString(
            positiveInfinity: "inf",
            negativeInfinity: "-inf",
            nan: "nan"
        )
        do {
            var line = try encoder.encode(value)
            line.append(UInt8(ascii: "\n"))
            return line
        } catch {
            throw .storage(operation: "encode", message: error.localizedDescription)
        }
    }

    private static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.nonConformingFloatDecodingStrategy = .convertFromString(
            positiveInfinity: "inf",
            negativeInfinity: "-inf",
            nan: "nan"
        )
        return decoder
    }
}
