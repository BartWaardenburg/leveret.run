import Foundation

/// The body of `GET /prepared-runs`, split for the watch.
///
/// The application context has a size limit, so the runs go in the context and each route goes as its own file.
public struct PreparedRunSetDocument: Hashable, Sendable {
    /// One route file.
    public struct RouteFile: Hashable, Sendable {
        public let metadata: WatchRouteFile
        /// The JSON of the `WatchRoute`.
        public let json: Data
    }

    /// The document with an empty `routes` array.
    public let contextJSON: Data
    /// The routes of the document, each identifier and hash one time. Two routes with the same line have one hash.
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
        var seen: Set<WatchRouteFile> = []
        routes = inline.compactMap { route in
            guard let id = route["id"] as? String, let hash = route["hash"] as? String,
                  seen.insert(WatchRouteFile(routeId: id, hash: hash)).inserted,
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
}
