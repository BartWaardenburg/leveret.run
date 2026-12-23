import Foundation

extension Components.Schemas.PreparedRunSet {
    /// Reads a body of `GET /prepared-runs` or of `GET /runs/next`, or returns `nil` for other data.
    ///
    /// `today` fills a field that version 1 does not have. A `cpSource` or a `display` with a value that this build does
    /// not know reads as `nil`, so the runs stay readable.
    public static func decode(_ data: Data, today: String, keepingRoutesOf cached: Self? = nil) -> Self? {
        let decoder = JSONDecoder()
        if let document = try? decoder.decode(Self.self, from: data) { return document }
        for keys in [["cpSource"], ["display"], ["cpSource", "display"]] {
            if let document = without(keys, data).flatMap({ try? decoder.decode(Self.self, from: $0) }) { return document }
        }
        guard let document = try? decoder.decode(Components.Schemas.PreparedRuns.self, from: data) else { return nil }
        return Self(document, today: today).keepingRoutes(of: cached)
    }

    /// The body `data` without `keys`, or `nil` when one of them is not there.
    private static func without(_ keys: [String], _ data: Data) -> Data? {
        guard var document = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        for key in keys {
            guard document.removeValue(forKey: key) != nil else { return nil }
        }
        return try? JSONSerialization.data(withJSONObject: document)
    }

    /// The time that the server made the document, or `nil` for a converted version 1.
    public var serverMs: Int64? { generatedAt > 0 ? generatedAt : nil }

    /// Converts version 1. It has no routes, no planned totals and no time of the server.
    public init(_ document: Components.Schemas.PreparedRuns, today: String) {
        self.init(
            version: ._2,
            generatedAt: 0,
            today: today,
            runs: document.runs.map { run in
                Components.Schemas.PreparedRunV2(
                    // The watch does not read `scheduledRunId`, and version 1 has only the prepared run identifier.
                    id: run.id, scheduledRunId: run.id, name: run.name, date: run.date, family: run.family, steps: run.steps
                )
            },
            routes: []
        )
    }

    /// Fills the route of each run without one from the run with the same identifier in `cached`.
    /// The identifier holds the revision, so the route is still the route of the run.
    private func keepingRoutes(of cached: Self?) -> Self {
        let known = Dictionary((cached?.runs ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var copy = self
        copy.runs = runs.map { run in
            guard run.routeId == nil, let old = known[run.id] else { return run }
            var merged = run
            merged.routeId = old.routeId
            merged.routeHash = old.routeHash
            return merged
        }
        return copy
    }
}
