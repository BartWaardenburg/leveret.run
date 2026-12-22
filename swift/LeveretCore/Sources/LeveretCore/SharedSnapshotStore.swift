import Foundation

/// A failure of ``SharedSnapshotStore``.
public enum SharedSnapshotError: Error, Equatable, Sendable {
    /// The snapshot did not encode to JSON.
    case encodingFailed
    /// The file system refused the write.
    case writeFailed(String)
    /// The file system refused the removal of a file that exists.
    case removeFailed(String)
}

/// The snapshot file in one folder, normally the App Group container.
///
/// The encoder sorts the keys, so equal values give equal bytes. The write is atomic,
/// so the widget extension reads the old file or the new file.
public struct SharedSnapshotStore: Sendable {
    /// The folder of the snapshot file.
    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// The location of the snapshot file.
    public var fileURL: URL {
        directory.appendingPathComponent(SharedSnapshot.fileName, isDirectory: false)
    }

    /// Returns the stored snapshot, or `nil` for a missing file, a file that does not decode, or another version.
    public func load() -> SharedSnapshot? {
        guard let data = try? Data(contentsOf: fileURL),
              let snapshot = try? JSONDecoder().decode(SharedSnapshot.self, from: data),
              snapshot.version == SharedSnapshot.formatVersion
        else { return nil }
        return snapshot
    }

    /// Writes the snapshot. Returns `false` and writes nothing when the stored values are equal.
    ///
    /// The comparison ignores `generatedAtMs`, so a snapshot with only a new write time is not a change.
    @discardableResult
    public func save(_ snapshot: SharedSnapshot) throws(SharedSnapshotError) -> Bool {
        if var stored = load() {
            stored.generatedAtMs = snapshot.generatedAtMs
            if stored == snapshot { return false }
        }
        let data: Data
        do {
            data = try Self.encoder.encode(snapshot)
        } catch {
            throw .encodingFailed
        }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: fileURL, options: .atomic)
        } catch {
            throw .writeFailed(error.localizedDescription)
        }
        return true
    }

    /// Removes the snapshot file. A missing file is not an error.
    public func clear() throws(SharedSnapshotError) {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        do {
            try FileManager.default.removeItem(at: fileURL)
        } catch {
            throw .removeFailed(error.localizedDescription)
        }
    }

    private static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }
}
