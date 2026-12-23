import Foundation
import LeveretAPI
import LeveretCore

/// The conversion between the prepared runs of the API and the files of ``WatchPlanLibrary``.
///
/// Each function with a document runs away from the main actor, because the main actor records the run.
enum WatchPreparedRunFiles {
    private typealias RunSet = Components.Schemas.PreparedRunSet

    /// The new prepared runs with the state of the files.
    struct Update: Sendable {
        let runs: [RunPlan]
        let values: WatchDocumentValues
        let change: WatchPlanLibrary.Change
    }

    /// The prepared runs on disk at the launch.
    static func runs(_ held: WatchPlanLibrary.Held) -> [RunPlan] {
        let document = held.plans.lazy.compactMap { RunSet.decode($0, today: WatchDay.today()) }.first
        return document.map(RunPlan.runs) ?? []
    }

    /// Stores the answer of the server to `request`. `kept` is each route file that must stay without a prepared run.
    @concurrent static func accept(
        answer document: Components.Schemas.PreparedRunSet, request: Int, epoch: Int, kept: Set<WatchRouteFile>, in library: WatchPlanLibrary
    ) async -> Update? {
        let runs = RunPlan.runs(of: document)
        guard let plan = plan(document, runs: runs, kept: kept) else { return nil }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        return await library.acceptAnswer(plan, request: request, nowMs: nowMs, epoch: epoch)
            .map { Update(runs: runs, values: WatchDocumentValues(document), change: $0) }
    }

    /// Stores the prepared runs of a context of the iPhone.
    @concurrent static func accept(
        context json: Data, contextMs: Int64, epoch: Int, kept: Set<WatchRouteFile>, in library: WatchPlanLibrary
    ) async -> Update? {
        guard json.count <= WatchPlanLibrary.maximumPlanBytes else { return nil }
        let today = WatchDay.today()
        let held = await library.plan(epoch: epoch).flatMap { RunSet.decode($0, today: today) }
        guard let document = RunSet.decode(json, today: today, keepingRoutesOf: held) else { return nil }
        let runs = RunPlan.runs(of: document)
        guard let plan = plan(document, runs: runs, kept: kept) else { return nil }
        return await library.acceptContext(plan, contextMs: contextMs, epoch: epoch)
            .map { Update(runs: runs, values: WatchDocumentValues(document), change: $0) }
    }

    private static func plan(_ document: RunSet, runs: [RunPlan], kept: Set<WatchRouteFile>) -> WatchPlanLibrary.Plan? {
        var stored = document
        stored.routes = []
        guard let json = try? JSONEncoder().encode(stored) else { return nil }
        let routes = document.routes.map {
            WatchRouteDocument(id: $0.id, hash: $0.hash, name: $0.name, distanceM: $0.distanceM, polyline: $0.polyline)
        }
        return WatchPlanLibrary.Plan(json: json, serverMs: document.serverMs, routes: routes, routeFiles: kept.union(runs.compactMap(\.route)))
    }
}

extension WatchDocumentValues {
    init(_ document: Components.Schemas.PreparedRunSet) {
        self.init(
            displaySeq: document.display.map { Int($0.changeSeq) },
            distanceUnit: document.display.flatMap { DistanceUnitChoice(rawValue: $0.distanceUnit.rawValue) },
            powerDisplay: document.display?.powerDisplay.rawValue,
            cpWatts: document.cpWatts,
            cpSource: document.cpSource.flatMap { RecordingPowerSource(rawValue: $0.rawValue) },
            halfMarathonGoalSec: document.halfMarathonGoalSec.map(Double.init)
        )
    }
}

/// The calendar day of the watch.
enum WatchDay {
    /// The day of `date` in the time zone of the watch at this moment, as `yyyy-MM-dd`.
    static func today(at date: Date = Date()) -> String {
        IsoDay.string(from: date, timeZone: .autoupdatingCurrent)
    }
}
