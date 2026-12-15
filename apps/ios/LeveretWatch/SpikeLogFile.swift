import Foundation
import LeveretCore

/// The CSV file of one spike session in the Documents folder of the watch application.
///
/// The file has the header of ``SpikeLogRow``, one row per second, and a `gap` line for each power gap over the limit.
/// Each line goes to the file at once, so a crash loses at most the current line.
final class SpikeLogFile {
    /// The name of the file, for example `spike-20261216-071500.csv`.
    let name: String
    private let handle: FileHandle

    /// Creates the file for a session that starts at `start`. Returns `nil` when the file cannot be created.
    init?(start: Date) {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        let name = "spike-\(formatter.string(from: start)).csv"
        guard let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        let url = folder.appendingPathComponent(name)
        guard FileManager.default.createFile(atPath: url.path, contents: Data()),
              let handle = try? FileHandle(forWritingTo: url)
        else { return nil }
        self.name = name
        self.handle = handle
        append(SpikeLogRow.header)
    }

    /// Appends one line. Returns `false` when the write failed.
    @discardableResult
    func append(_ line: String) -> Bool {
        do {
            try handle.write(contentsOf: Data((line + "\n").utf8))
            return true
        } catch {
            return false
        }
    }

    /// Writes the pending data to the disk and closes the file.
    func close() {
        try? handle.synchronize()
        try? handle.close()
    }
}
