import Foundation

/// The body of `GET /prepared-runs`, split for the watch.
///
/// The application context has a size limit, so the runs go in the context and each route goes as its own file.
public struct PreparedRunSetDocument: Codable, Hashable, Sendable {
    /// One route file.
    public struct RouteFile: Codable, Hashable, Sendable {
        public let metadata: WatchRouteFile
        /// The JSON of the `WatchRoute`.
        public let json: Data
    }

    /// The document with an empty `routes` array.
    public let contextJSON: Data
    /// The routes of the document, each line one time. The watch looks up a route by its hash, so one file serves
    /// each route with that line.
    public let routes: [RouteFile]
    /// The route hash of each prepared run with a route, by the identifier of the prepared run.
    public let routeHashes: [String: String]

    /// Reads `data`, or gives `nil` when it is not a document with runs and routes.
    public init?(_ data: Data) {
        guard var document = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let runs = document["runs"] as? [[String: Any]],
              let inline = document["routes"] as? [[String: Any]]
        else { return nil }
        document["routes"] = [Any]()
        guard let context = try? JSONSerialization.data(withJSONObject: document, options: [.sortedKeys]) else { return nil }
        contextJSON = context
        var seen: Set<String> = []
        routes = inline.compactMap { route in
            guard let id = route["id"] as? String, let hash = route["hash"] as? String,
                  seen.insert(hash).inserted,
                  let json = try? JSONSerialization.data(withJSONObject: route, options: [.sortedKeys])
            else { return nil }
            return RouteFile(metadata: WatchRouteFile(routeId: id, hash: hash), json: json)
        }
        routeHashes = Dictionary(
            runs.compactMap { run in
                guard let id = run["id"] as? String, let hash = run["routeHash"] as? String else { return nil }
                return (id, hash)
            },
            uniquingKeysWith: { first, _ in first }
        )
    }

    /// Returns the route files for the runs in `context`. The context can have fewer runs than this document, because
    /// it has a size limit, and the watch removes a route without a run.
    public func routeFiles(in context: WatchLinkContext) -> [RouteFile] {
        guard let sent = context.preparedRunSetJSON.flatMap(PreparedRunSetDocument.init) else { return [] }
        let hashes = Set(sent.routeHashes.values)
        return routes.filter { hashes.contains($0.metadata.hash) }
    }
}
