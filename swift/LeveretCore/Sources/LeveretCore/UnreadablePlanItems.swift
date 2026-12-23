import Foundation

/// The scheduled runs and the routes that the server could not read in its last lists.
///
/// The documents of the watch leave out such a run, and the route of a run, without a name for them. The phone then
/// takes both from the earlier document, so the watch does not lose them.
///
/// A document has one power source for its targets. A run of an earlier document with another source, or without a
/// known one, loses its power targets, because the watch would check them against the source of the new document.
public struct UnreadablePlanItems: Sendable {
    let runIds: Set<String>
    let routeIds: Set<String>
    /// The route of each scheduled run on the phone.
    let routeOfRun: [String: String]

    public init(runIds: Set<String> = [], routeIds: Set<String> = [], scheduled: [ScheduledRun] = []) {
        self.runIds = runIds
        self.routeIds = routeIds
        routeOfRun = Dictionary(scheduled.compactMap { run in run.routeId.map { (run.id, $0) } }, uniquingKeysWith: { first, _ in first })
    }

    private typealias Object = [String: Any]

    /// Returns the body `data` of `GET /runs/next` with the unreadable runs of `earlier`.
    func complete(nextRuns data: Data, from earlier: Data?) -> Data {
        guard !runIds.isEmpty, var document = Self.object(data), let old = earlier.flatMap(Self.object) else { return data }
        document["runs"] = runs(of: document, keeping: old)
        return (try? JSONSerialization.data(withJSONObject: document, options: [.sortedKeys])) ?? data
    }

    /// Returns `set` with the unreadable runs and routes of `earlier`.
    func complete(_ set: PreparedRunSetDocument, from earlier: PreparedRunSetDocument?) -> PreparedRunSetDocument {
        guard !runIds.isEmpty || !routeIds.isEmpty, let earlier,
              var document = Self.object(set.contextJSON), let old = Self.object(earlier.contextJSON)
        else { return set }
        // Two routes with the same line share one file, so the runs name the hash of the second route.
        let named = (old["runs"] as? [Object] ?? []).compactMap { run in
            (run["routeId"] as? String).flatMap { id in (run["routeHash"] as? String).map { (id, $0) } }
        }
        let hashes = Dictionary(named + earlier.routes.map { ($0.metadata.routeId, $0.metadata.hash) }, uniquingKeysWith: { first, _ in first })
        let runs = runs(of: document, keeping: old).map { run in
            guard run["routeHash"] == nil, let routeId = Self.scheduledRunId(of: run).flatMap({ routeOfRun[$0] }), routeIds.contains(routeId),
                  let hash = hashes[routeId]
            else { return run }
            return run.merging(["routeId": routeId, "routeHash": hash]) { $1 }
        }
        let used = Set(runs.compactMap { $0["routeHash"] as? String })
        let held = Set(set.routes.map(\.metadata.hash))
        let kept = earlier.routes.filter { used.contains($0.metadata.hash) && !held.contains($0.metadata.hash) }
        document["runs"] = runs
        document["routes"] = (set.routes + kept).compactMap { Self.object($0.json) }
        return (try? JSONSerialization.data(withJSONObject: document)).flatMap(PreparedRunSetDocument.init) ?? set
    }

    /// The runs of `document` with the unreadable runs of `earlier` that are not in the past, by date.
    private func runs(of document: Object, keeping earlier: Object) -> [Object] {
        let runs = document["runs"] as? [Object] ?? []
        let held = Set(runs.compactMap(Self.scheduledRunId))
        let today = document["today"] as? String ?? ""
        let source = document["cpSource"] as? String
        let isOtherScale = source != nil && source != earlier["cpSource"] as? String
        let kept = (earlier["runs"] as? [Object] ?? []).filter { run in
            guard let id = Self.scheduledRunId(of: run), runIds.contains(id), !held.contains(id) else { return false }
            return Self.date(of: run) >= today
        }.map { isOtherScale ? Self.withoutPowerTargets($0) : $0 }
        return kept.isEmpty ? runs : (runs + kept).sorted { Self.date(of: $0) < Self.date(of: $1) }
    }

    private static func withoutPowerTargets(_ run: Object) -> Object {
        guard let steps = run["steps"] as? [Object] else { return run }
        let kept = steps.map { step in
            (step["target"] as? Object)?["type"] as? String == "power" ? step.merging(["target": ["type": "none"]]) { $1 } : step
        }
        return run.merging(["steps": kept]) { $1 }
    }

    private static func date(of run: Object) -> String { run["date"] as? String ?? "" }

    /// The scheduled run of a prepared run. Version 1 has it only in the identifier `sr.<scheduled run>.<revision>`.
    private static func scheduledRunId(of run: Object) -> String? {
        if let id = run["scheduledRunId"] as? String { return id }
        guard let id = run["id"] as? String, id.hasPrefix("sr."), let end = id.lastIndex(of: "."), end > id.index(id.startIndex, offsetBy: 2)
        else { return nil }
        return String(id[id.index(id.startIndex, offsetBy: 3)..<end])
    }

    private static func object(_ data: Data) -> Object? { (try? JSONSerialization.jsonObject(with: data)) as? Object }
}
