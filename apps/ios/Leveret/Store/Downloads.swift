import Foundation
import Synchronization

/// One ZIP archive with the recordings and the samples of a part of the runs, from `ExportArchive`.
struct ExportArchive: Codable, Hashable, Sendable {
    var index: Int
    var runCount: Int
    /// The size of the archive. It differs only when a file is damaged or gone.
    var bytes: Int
}

/// The answer of `GET /account/export/archives`.
struct ExportArchives: Codable, Hashable, Sendable {
    /// A run whose files are too large for one archive. No archive holds them.
    struct OversizedRun: Codable, Hashable, Sendable {
        var runId: String
        var bytes: Int
    }

    var archives: [ExportArchive]
    /// Absent when the archives hold the files of each run.
    var oversizedRuns: [OversizedRun]?
}

/// A file that the runner downloads from the server.
///
/// The archives of an account change with its runs. The whole archive is the identity, so a file of an earlier
/// list never stands for the archive of a later one.
enum DownloadItem: Hashable, Sendable {
    /// The original recording of a run.
    case recording(runId: String)
    case archive(ExportArchive)

    /// The size that the server gave before the download. The answer of an archive has no length.
    var expectedBytes: Int? {
        guard case let .archive(archive) = self, archive.bytes > 0 else { return nil }
        return archive.bytes
    }
}

enum DownloadState: Hashable, Sendable {
    /// `expected` is `nil` while nobody knows the size.
    case running(received: Int, expected: Int?)
    case ready(URL)
    case failed(String)
}

/// One request whose answer goes to a file, because an archive can be larger than the memory of the app.
final class FileTransfer: Sendable {
    /// The status of the answer and the filename that the server gives.
    struct Answer: Sendable {
        var status: Int
        var filename: String?
        /// The body of an answer that is not 2xx, up to ``errorLimit``. The file gets no part of it.
        var errorBody = Data()
    }

    /// The largest part of an error body that the phone reads.
    private static let errorLimit = 64 * 1024

    private struct State {
        var task: URLSessionDownloadTask?
        var isCancelled = false
    }

    private let state = Mutex(State())

    var receivedBytes: Int { state.withLock { Int(clamping: $0.task?.countOfBytesReceived ?? 0) } }
    /// The length of the answer, or `nil` for an answer without one.
    var expectedBytes: Int? {
        state.withLock { $0.task.map(\.countOfBytesExpectedToReceive) }.flatMap { $0 > 0 ? Int(clamping: $0) : nil }
    }

    /// Sends the request and moves the body of a 2xx answer to `destination`. A cancelled task stops the request.
    /// After an error answer, the transfer can send the request again.
    func run(_ request: URLRequest, session: URLSession, to destination: URL) async throws -> Answer {
        let answer: Answer = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let task = session.downloadTask(with: request) { file, response, error in
                    // The system removes the file when this handler returns.
                    continuation.resume(with: Result { try Self.keep(file, response, error, at: destination) })
                }
                let isCancelled = state.withLock { state in
                    state.task = task
                    return state.isCancelled
                }
                // A cancelled task still calls its handler.
                if isCancelled { task.cancel() } else { task.resume() }
            }
        } onCancel: {
            let task = state.withLock { state in
                state.isCancelled = true
                return state.task
            }
            task?.cancel()
        }
        // The bytes of an error are no progress of the file.
        if !(200..<300 ~= answer.status) { state.withLock { $0.task = nil } }
        return answer
    }

    private static func keep(_ file: URL?, _ response: URLResponse?, _ error: (any Error)?, at destination: URL) throws -> Answer {
        guard let file, let http = response as? HTTPURLResponse else { throw error ?? URLError(.badServerResponse) }
        guard 200..<300 ~= http.statusCode else {
            let body = try? FileHandle(forReadingFrom: file).read(upToCount: errorLimit)
            return Answer(status: http.statusCode, errorBody: body ?? Data())
        }
        try FileManager.default.moveItem(at: file, to: destination)
        return Answer(status: http.statusCode, filename: http.suggestedFilename)
    }
}

/// The check that a ZIP file is whole.
enum ZipEnd {
    /// The size of the last record of a ZIP file without a comment. The server writes no comment.
    private static let length: UInt64 = 22
    private static let signature = Data([0x50, 0x4B, 0x05, 0x06])

    /// `true` when the file ends with the last record of a ZIP file.
    ///
    /// The server breaks the connection when it cannot read a file, and the answer has no length. A part of an archive
    /// has no such record.
    static func isPresent(in file: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
        defer { try? handle.close() }
        guard let size = try? handle.seekToEnd(), size >= length else { return false }
        guard (try? handle.seek(toOffset: size - length)) != nil else { return false }
        return (try? handle.read(upToCount: signature.count)) == signature
    }
}
