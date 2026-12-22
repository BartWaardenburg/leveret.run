import Foundation

/// A failure of ``PhoneCache``.
public enum PhoneCacheError: Error, Equatable, Sendable {
    /// The key has a character outside `a-z`, `0-9` and `-`, or it is empty.
    case invalidKey(String)
    /// The value did not encode to JSON.
    case encodingFailed
    /// The file system refused the write.
    case writeFailed(String)
    /// The file system refused the removal of a file that exists.
    case removeFailed(String)
}

/// One cached value and the moment of the save.
public struct PhoneCacheEntry<Value> {
    /// The decoded value.
    public let value: Value
    /// The moment of the save.
    public let savedAt: Date
    /// The version of the value from the caller, or 0.
    public let version: Int
}

extension PhoneCacheEntry: Sendable where Value: Sendable {}

/// A JSON file cache with one file for each key.
///
/// The phone shows the last good copy of each document at once, also offline, and replaces it after a refresh.
/// A file that does not decode, or that has another format version, reads as a missing file.
public struct PhoneCache: Sendable {
    /// The version of the file envelope. A change of the envelope increments it, so old files read as missing.
    public static let formatVersion = 2

    /// The folder of the cache files.
    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// Writes `value` under `key`. The write is atomic, so a reader sees the old file or the new file.
    ///
    /// `version` goes into the same file, so the value and its version never come from two writes.
    public func save<Value: Encodable>(_ value: Value, key: String, version: Int = 0, now: Date = Date()) throws(PhoneCacheError) {
        let url = try fileURL(for: key)
        let data: Data
        do {
            data = try Self.encoder.encode(Envelope(version: Self.formatVersion, savedAtMs: Self.milliseconds(now), valueVersion: version, value: value))
        } catch {
            throw .encodingFailed
        }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        } catch {
            throw .writeFailed(error.localizedDescription)
        }
    }

    /// Returns the value under `key`, or `nil` when the file is missing, does not decode, or has another version.
    public func load<Value: Decodable>(_ type: Value.Type, key: String) -> PhoneCacheEntry<Value>? {
        guard let url = try? fileURL(for: key), let data = try? Data(contentsOf: url) else { return nil }
        guard let envelope = try? Self.decoder.decode(Envelope<Value>.self, from: data),
              envelope.version == Self.formatVersion
        else { return nil }
        return PhoneCacheEntry(
            value: envelope.value, savedAt: Date(timeIntervalSince1970: Double(envelope.savedAtMs) / 1000), version: envelope.valueVersion
        )
    }

    /// Returns the size in bytes of the file under `key` on disk, or `nil` when the file is missing.
    public func storedByteCount(key: String) -> Int? {
        guard let url = try? fileURL(for: key),
              let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = attributes[.size] as? NSNumber
        else { return nil }
        return size.intValue
    }

    /// Removes the file under `key`. A missing file is not an error.
    public func remove(key: String) throws(PhoneCacheError) {
        try Self.removeItem(at: try fileURL(for: key))
    }

    /// Removes every cache file. A missing folder is not an error.
    public func clear() throws(PhoneCacheError) {
        try Self.removeItem(at: directory)
    }

    static func removeItem(at url: URL) throws(PhoneCacheError) {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        do {
            try FileManager.default.removeItem(at: url)
        } catch {
            throw .removeFailed(error.localizedDescription)
        }
    }

    /// Returns `true` when `key` is a safe file name: 1 to 64 characters of `a-z`, `0-9` and `-`.
    public static func isValid(key: String) -> Bool {
        guard !key.isEmpty, key.count <= 64 else { return false }
        return key.unicodeScalars.allSatisfy { scalar in
            ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) || scalar == "-"
        }
    }

    private func fileURL(for key: String) throws(PhoneCacheError) -> URL {
        guard Self.isValid(key: key) else { throw .invalidKey(key) }
        return directory.appendingPathComponent("\(key).json", isDirectory: false)
    }

    private static func milliseconds(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded())
    }

    private static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }

    private static var decoder: JSONDecoder { JSONDecoder() }
}

/// The file form of one cache entry.
private struct Envelope<Value> {
    let version: Int
    let savedAtMs: Int64
    let valueVersion: Int
    let value: Value
}

extension Envelope: Encodable where Value: Encodable {}
extension Envelope: Decodable where Value: Decodable {}
