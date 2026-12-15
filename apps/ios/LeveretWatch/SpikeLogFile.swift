import Foundation
import LeveretCore

/// The CSV file of one spike session in the Documents folder of the watch application.
///
/// The file has the header of ``SpikeLogRow``, one row per second, and a `gap` line for each power gap over the limit.
/// Each line goes to the file at once. The file moves to permanent storage every 10 seconds and at the close,
/// so a crash loses at most 10 seconds of rows. Each method throws the first file error of the session.
final class SpikeLogFile {
    /// The name of the file, for example `spike-20261216-071500.csv`.
    let name: String
    private var writer: SpikeLogWriter<FileHandleSink>

    /// Creates the file for a session that starts at `start`, and writes the header.
    init(start: Date) throws(SpikeLogError) {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        let name = "spike-\(formatter.string(from: start)).csv"
        guard let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            throw SpikeLogError(operation: .create, message: "The Documents folder is not available.")
        }
        let url = folder.appendingPathComponent(name)
        guard FileManager.default.createFile(atPath: url.path, contents: Data()) else {
            throw SpikeLogError(operation: .create, message: "The file \(name) could not be created.")
        }
        let handle: FileHandle
        do {
            handle = try FileHandle(forWritingTo: url)
        } catch {
            throw SpikeLogError(operation: .create, message: error.localizedDescription)
        }
        self.name = name
        writer = SpikeLogWriter(sink: FileHandleSink(handle: handle), synchronizeInterval: 10)
        try writer.append(SpikeLogRow.header, at: 0)
    }

    /// Appends one line. `time` is the seconds from the start of the session.
    func append(_ line: String, at time: Double) throws(SpikeLogError) {
        try writer.append(line, at: time)
    }

    /// Writes the pending data to permanent storage and closes the file.
    func close() throws(SpikeLogError) {
        try writer.close()
    }
}

private struct FileHandleSink: SpikeLogSink {
    let handle: FileHandle

    func write(_ data: Data) throws {
        try handle.write(contentsOf: data)
    }

    func synchronize() throws {
        try handle.synchronize()
    }

    func close() throws {
        try handle.close()
    }
}
