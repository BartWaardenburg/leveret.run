import Foundation

/// The phone cache of binary `LRP1` route packs, stored as `<routeHash>-<tilesetHash>.lrp`.
///
/// Each cached pack keeps its server `ETag` for conditional `If-None-Match` requests. A 204 answer
/// records a 24 hour empty marker for the route and tileset so repeated syncs skip redundant requests.
/// The index also stores the owning account and the last tileset delivered to the watch so relaunches
/// preserve the cache and failed tileset refreshes retry until delivery succeeds.
public struct RoutePackCache: Sendable {
    /// The lifetime of a 204 empty marker, in milliseconds (24 hours).
    public static let emptyMarkerTTLMs: Int64 = 24 * 60 * 60 * 1000

    /// One validated route pack read from or written to the cache.
    public struct CachedPack: Equatable, Sendable {
        public let data: Data
        public let hash: String
        public let tilesetHash: String
        public let etag: String?

        public init(data: Data, hash: String, tilesetHash: String, etag: String?) {
            self.data = data
            self.hash = hash
            self.tilesetHash = tilesetHash
            self.etag = etag
        }
    }

    private struct Index: Codable {
        struct Entry: Codable, Equatable {
            var tilesetHash: String
            var etag: String?
        }

        var ownerId: String?
        var entries: [String: Entry] = [:]
        var emptyMarkers: [String: Int64] = [:]
        var deliveredTilesets: [String: String] = [:]
    }

    private static let indexFileName = "index.json"

    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// Ensures the cache belongs to `ownerId`, clearing all files when the account changes or signs out.
    ///
    /// Calling this with the same `ownerId` across app relaunches keeps cached packs, 24 hour empty
    /// markers, and delivered tileset records intact.
    public func ensureOwner(_ ownerId: String?) {
        guard let ownerId, !ownerId.isEmpty else {
            removeAll()
            return
        }
        let index = readIndex()
        if index.ownerId == ownerId { return }
        removeAll()
        guard (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else {
            return
        }
        writeIndex(Index(ownerId: ownerId))
    }

    /// Reads the cached pack for `hash`, or returns `nil` when absent, stale, or invalid.
    ///
    /// When `tilesetHash` is not `nil`, the cached pack must match that tileset hash.
    public func load(hash: String, tilesetHash: String? = nil) -> CachedPack? {
        guard WatchRouteDocument.isHash(hash) else { return nil }
        let index = readIndex()
        guard let entry = index.entries[hash] else { return nil }
        if let tilesetHash, entry.tilesetHash != tilesetHash { return nil }
        guard let url = packURL(hash: hash, tilesetHash: entry.tilesetHash),
              let data = readPackData(at: url, hash: hash, expectedTilesetHash: entry.tilesetHash)
        else { return nil }
        return CachedPack(data: data, hash: hash, tilesetHash: entry.tilesetHash, etag: entry.etag)
    }

    /// Returns the stored `ETag` for `hash` only when the cached pack file passes validation.
    public func etag(hash: String) -> String? {
        guard let cached = load(hash: hash), let etag = cached.etag, !etag.isEmpty else { return nil }
        return etag
    }

    /// Validates and stores `data` for `hash`, removing any older tileset file for the same route hash.
    @discardableResult
    public func save(_ data: Data, hash: String, etag: String?) -> CachedPack? {
        guard let header = RoutePack.validate(data: data, routeHash: hash),
              let url = packURL(hash: hash, tilesetHash: header.tilesetHash),
              (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil,
              (try? data.write(to: url, options: .atomic)) != nil
        else { return nil }

        var index = readIndex()
        if let previous = index.entries[hash], previous.tilesetHash != header.tilesetHash,
           let oldURL = packURL(hash: hash, tilesetHash: previous.tilesetHash) {
            try? FileManager.default.removeItem(at: oldURL)
        }
        let resolvedETag = etag ?? "\"\(hash)-\(header.tilesetHash)-\(RoutePack.version)\""
        index.entries[hash] = Index.Entry(tilesetHash: header.tilesetHash, etag: resolvedETag)
        let prefix = "\(hash)-"
        index.emptyMarkers = index.emptyMarkers.filter { !$0.key.hasPrefix(prefix) }
        writeIndex(index)
        return CachedPack(data: data, hash: hash, tilesetHash: header.tilesetHash, etag: resolvedETag)
    }

    /// Returns the last tileset hash delivered cleanly to the watch for `hash`, or `nil`.
    public func deliveredTileset(hash: String) -> String? {
        guard WatchRouteDocument.isHash(hash) else { return nil }
        return readIndex().deliveredTilesets[hash]
    }

    /// Records that a pack with `tilesetHash` for `hash` completed transfer to the watch.
    public func markDelivered(hash: String, tilesetHash: String) {
        guard WatchRouteDocument.isHash(hash), WatchRouteDocument.isHash(tilesetHash) else { return }
        guard (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else {
            return
        }
        var index = readIndex()
        guard index.deliveredTilesets[hash] != tilesetHash else { return }
        index.deliveredTilesets[hash] = tilesetHash
        writeIndex(index)
    }

    /// Clears all delivered tileset records when the watch unpairs or changes owner.
    public func clearDelivered() {
        var index = readIndex()
        guard !index.deliveredTilesets.isEmpty else { return }
        index.deliveredTilesets = [:]
        writeIndex(index)
    }

    /// Returns `true` when `hash` and `tilesetKey` have a fresh 204 empty marker at `nowMs`.
    public func isMarkedEmpty(hash: String, tilesetKey: String, nowMs: Int64) -> Bool {
        guard WatchRouteDocument.isHash(hash) else { return false }
        let index = readIndex()
        guard let recordedAtMs = index.emptyMarkers[Self.markerKey(hash: hash, tilesetKey: tilesetKey)] else {
            return false
        }
        guard nowMs >= recordedAtMs else { return false }
        return nowMs - recordedAtMs < Self.emptyMarkerTTLMs
    }

    /// Stores a 24 hour empty marker for `hash` and `tilesetKey`.
    public func markEmpty(hash: String, tilesetKey: String, nowMs: Int64) {
        guard WatchRouteDocument.isHash(hash) else { return }
        guard (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else {
            return
        }
        var index = readIndex()
        index.emptyMarkers[Self.markerKey(hash: hash, tilesetKey: tilesetKey)] = nowMs
        writeIndex(index)
    }

    /// Removes cached packs, empty markers, and delivered tileset records for route hashes not in `hashes`.
    public func prune(keeping hashes: Set<String>) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        for name in names where name.hasSuffix(".lrp") {
            let hash = String(name.prefix(16))
            if !hashes.contains(hash) {
                try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
            }
        }
        var index = readIndex()
        let beforeEntries = index.entries
        let beforeMarkers = index.emptyMarkers
        let beforeDelivered = index.deliveredTilesets
        index.entries = index.entries.filter { hashes.contains($0.key) }
        index.emptyMarkers = index.emptyMarkers.filter { entry in
            hashes.contains(String(entry.key.prefix(16)))
        }
        index.deliveredTilesets = index.deliveredTilesets.filter { hashes.contains($0.key) }
        if index.entries != beforeEntries || index.emptyMarkers != beforeMarkers || index.deliveredTilesets != beforeDelivered {
            writeIndex(index)
        }
    }

    /// Removes the entire cache directory.
    public func removeAll() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func packURL(hash: String, tilesetHash: String) -> URL? {
        guard WatchRouteDocument.isHash(hash), WatchRouteDocument.isHash(tilesetHash) else { return nil }
        return directory.appendingPathComponent("\(hash)-\(tilesetHash).lrp", isDirectory: false)
    }

    private func readPackData(at url: URL, hash: String, expectedTilesetHash: String) -> Data? {
        guard let size = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber,
              size.intValue <= RoutePack.maximumBytes,
              let data = try? Data(contentsOf: url),
              let header = RoutePack.validate(data: data, routeHash: hash),
              header.tilesetHash == expectedTilesetHash
        else { return nil }
        return data
    }

    private func readIndex() -> Index {
        let url = directory.appendingPathComponent(Self.indexFileName, isDirectory: false)
        guard let data = try? Data(contentsOf: url),
              let index = try? JSONDecoder().decode(Index.self, from: data)
        else { return Index() }
        return index
    }

    private func writeIndex(_ index: Index) {
        let url = directory.appendingPathComponent(Self.indexFileName, isDirectory: false)
        guard let data = try? WatchLinkEnvelope.makeEncoder().encode(index) else { return }
        try? data.write(to: url, options: .atomic)
    }

    private static func markerKey(hash: String, tilesetKey: String) -> String {
        "\(hash)-\(tilesetKey)"
    }
}
