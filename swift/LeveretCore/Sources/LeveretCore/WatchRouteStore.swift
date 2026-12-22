import Foundation

/// The route files of the watch: one `<routeId>-<hash>.json` file per route in ``directory``.
///
/// A route comes inline from the API or as a file from the phone. Both ways write the same file. The store
/// refuses a route whose line does not match its hash or does not decode, so the route page never opens a broken line.
public struct WatchRouteStore: Sendable {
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

    /// The route with `id` and `hash`, or `nil` when the file is missing or damaged.
    public func load(id: String, hash: String) -> WatchRouteDocument? {
        guard let url = url(id: id, hash: hash), let route = read(url), route.id == id, route.hash == hash else { return nil }
        return route
    }

    /// Each usable route in the store, by file name.
    public func routes() -> [WatchRouteDocument] {
        fileNames().compactMap { read(directory.appendingPathComponent($0)) }
    }

    /// Removes each file that `files` does not name.
    public func prune(keeping files: Set<WatchRouteFile>) {
        let kept = Set(files.map { Self.fileName(id: $0.routeId, hash: $0.hash) })
        for name in fileNames() where !kept.contains(name) {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
    }

    /// Removes the folder with every route.
    public func removeAll() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func fileNames() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).filter { $0.hasSuffix(".json") }.sorted()
    }

    private func read(_ url: URL) -> WatchRouteDocument? {
        guard let data = try? Data(contentsOf: url), let route = WatchRouteDocument.decode(data), route.isUsable else { return nil }
        return route
    }

    private func url(id: String, hash: String) -> URL? {
        guard UploadQueue.isSafe(runId: id), WatchRouteDocument.isHash(hash) else { return nil }
        return directory.appendingPathComponent(Self.fileName(id: id, hash: hash), isDirectory: false)
    }

    private static func fileName(id: String, hash: String) -> String { "\(id)-\(hash).json" }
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

    /// The route in the JSON `data`, or `nil` when it does not decode.
    public static func decode(_ data: Data) -> WatchRouteDocument? {
        try? JSONDecoder().decode(WatchRouteDocument.self, from: data)
    }

    /// The hash of a line.
    public static func hash(of polyline: String) -> String {
        String(SHA256.hex(Data(polyline.utf8)).prefix(16))
    }

    /// The line of the route, or `nil` when it does not decode.
    public var line: RouteLine? { RouteLine(encoded: polyline, distanceM: distanceM) }

    var isUsable: Bool { hash == Self.hash(of: polyline) && line != nil }

    static func isHash(_ text: String) -> Bool {
        text.count == 16 && text.allSatisfy { "0123456789abcdef".contains($0) }
    }
}
