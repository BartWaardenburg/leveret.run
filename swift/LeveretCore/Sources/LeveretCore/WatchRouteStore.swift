import Foundation

/// The route files of the watch: one `<routeId>-<hash>.json` file per route in ``directory``.
///
/// A route comes inline from the API or as a file from the phone. Both ways write the same file. The store
/// refuses a route whose line does not match its hash or does not decode, so the route page never opens a broken line.
/// It looks up a line by its hash: two routes with the same line can share one file, because the phone sends a hash once.
public struct WatchRouteStore: Sendable {
    /// The largest route file that the store reads.
    ///
    /// A line has at most 5 000 points of 14 bytes, and JSON can double a byte: 140 KB. The rest is for the name.
    /// A route of the server has at most 1 500 points and is 3 to 16 KB.
    public static let maximumFileBytes = 256 * 1024

    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// Writes `route`, and returns `true` when the store holds it. A second write of the same route changes nothing.
    @discardableResult
    public func save(_ route: WatchRouteDocument) -> Bool {
        guard route.isUsable, let url = url(id: route.id, hash: route.hash) else { return false }
        if read(url) == route { return true }
        guard let data = try? WatchLinkEnvelope.makeEncoder().encode(route),
              (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil
        else { return false }
        return (try? data.write(to: url, options: .atomic)) != nil
    }

    /// The route with `id` and `hash`, else a route with the same line, or `nil` without a usable file.
    public func load(id: String, hash: String) -> WatchRouteDocument? {
        guard WatchRouteDocument.isHash(hash) else { return nil }
        if let url = url(id: id, hash: hash), let route = read(url), route.id == id, route.hash == hash { return route }
        return fileNames().lazy.filter { Self.hash(ofFile: $0) == hash }
            .compactMap { read(directory.appendingPathComponent($0)) }
            .first { $0.hash == hash }
    }

    /// Each usable route in the store, by file name.
    public func routes() -> [WatchRouteDocument] {
        fileNames().compactMap { read(directory.appendingPathComponent($0)) }
    }

    /// Writes `data` as `<hash>.lrp`, and returns `true` when the store holds it.
    ///
    /// Refuses data that does not decode as a valid `LRP1` pack for `hash`.
    @discardableResult
    public func savePack(_ data: Data, hash: String) -> Bool {
        guard let url = packURL(hash: hash), RoutePack.isValid(data: data, routeHash: hash) else { return false }
        if packData(hash: hash) == data { return true }
        guard (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else {
            return false
        }
        return (try? data.write(to: url, options: .atomic)) != nil
    }

    /// The stored `LRP1` pack bytes for `hash`, or `nil` when absent, oversized, or invalid.
    public func packData(hash: String) -> Data? {
        guard let url = packURL(hash: hash),
              let size = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber,
              size.intValue <= RoutePack.maximumBytes,
              let data = try? Data(contentsOf: url),
              RoutePack.isValid(data: data, routeHash: hash)
        else { return nil }
        return data
    }

    /// The hash of each usable route pack on disk, in sorted order.
    public func packHashes() -> [String] {
        packFileNames().compactMap { name in
            let hash = String(name.dropLast(".lrp".count))
            return packData(hash: hash) == nil ? nil : hash
        }
    }

    /// Removes each route and pack file with a line that `files` does not name.
    public func prune(keeping files: Set<WatchRouteFile>) {
        let kept = Set(files.map(\.hash))
        for name in fileNames() where !kept.contains(Self.hash(ofFile: name)) {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
        for name in packFileNames() where !kept.contains(String(name.dropLast(".lrp".count))) {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
    }

    /// Removes the folder with every route and route pack.
    public func removeAll() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func fileNames() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).filter { $0.hasSuffix(".json") }.sorted()
    }

    private func packFileNames() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).filter { $0.hasSuffix(".lrp") }.sorted()
    }

    private func read(_ url: URL) -> WatchRouteDocument? {
        guard let route = WatchRouteDocument.read(url), route.isUsable else { return nil }
        return route
    }

    private func url(id: String, hash: String) -> URL? {
        guard UploadQueue.isSafe(runId: id), WatchRouteDocument.isHash(hash) else { return nil }
        return directory.appendingPathComponent(Self.fileName(id: id, hash: hash), isDirectory: false)
    }

    private func packURL(hash: String) -> URL? {
        guard WatchRouteDocument.isHash(hash) else { return nil }
        return directory.appendingPathComponent("\(hash).lrp", isDirectory: false)
    }

    private static func fileName(id: String, hash: String) -> String { "\(id)-\(hash).json" }

    private static func hash(ofFile name: String) -> String { String(name.dropLast(".json".count).suffix(16)) }
}

/// One route as `GET /prepared-runs` and the route file of the phone give it. The decoder ignores an unknown key.
public struct WatchRouteDocument: Codable, Hashable, Sendable {
    public var id: String
    /// The first 16 hexadecimal characters of the SHA-256 of ``polyline``.
    public var hash: String
    public var name: String
    public var distanceM: Double
    /// The line as an encoded polyline with five decimals.
    public var polyline: String

    public init(id: String, hash: String, name: String, distanceM: Double, polyline: String) {
        self.id = id
        self.hash = hash
        self.name = name
        self.distanceM = distanceM
        self.polyline = polyline
    }

    /// The route in the file at `url`, or `nil` for a file that is too large or does not decode.
    /// The size check comes before the read, so a wrong file costs nothing.
    static func read(_ url: URL) -> WatchRouteDocument? {
        guard let size = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber,
              size.intValue <= WatchRouteStore.maximumFileBytes,
              let data = try? Data(contentsOf: url)
        else { return nil }
        return decode(data)
    }

    /// The route in the JSON `data`, or `nil` when it is too large or does not decode.
    public static func decode(_ data: Data) -> WatchRouteDocument? {
        guard data.count <= WatchRouteStore.maximumFileBytes else { return nil }
        return try? JSONDecoder().decode(WatchRouteDocument.self, from: data)
    }

    /// The hash of a line.
    public static func hash(of polyline: String) -> String {
        String(SHA256.hex(Data(polyline.utf8)).prefix(16))
    }

    /// The line of the route, or `nil` when it does not decode.
    public var line: RouteLine? { RouteLine(encoded: polyline, distanceM: distanceM) }

    var isUsable: Bool {
        polyline.utf8.count + name.utf8.count <= WatchRouteStore.maximumFileBytes && hash == Self.hash(of: polyline) && line != nil
    }

    static func isHash(_ text: String) -> Bool {
        text.count == 16 && text.allSatisfy { "0123456789abcdef".contains($0) }
    }
}

/// The names and the lengths of the routes on the watch, for the lists and the status.
public struct WatchRouteIndex: Hashable, Sendable {
    public struct Summary: Hashable, Sendable {
        public let name: String
        public let distanceM: Double
    }

    private var files: [WatchRouteFile: Summary] = [:]
    private var lines: [String: Summary] = [:]

    public init(_ routes: [WatchRouteDocument] = []) {
        for route in routes {
            let summary = Summary(name: route.name, distanceM: route.distanceM)
            files[WatchRouteFile(routeId: route.id, hash: route.hash)] = summary
            lines[route.hash] = lines[route.hash] ?? summary
        }
    }

    /// The route of `file`, else a route with the same line, or `nil` when the watch does not have the line.
    public subscript(file: WatchRouteFile) -> Summary? { files[file] ?? lines[file.hash] }

    /// The hash of each line on the watch, in order.
    public var hashes: [String] { lines.keys.sorted() }
}
