import Foundation
import LeveretCore
import Testing

private let runs = Data(#"{"version":1,"runs":[]}"#.utf8)

private func runSet(_ names: [(run: String, route: String, hash: String)], padding: Int = 0) throws -> PreparedRunSetDocument {
    let document: [String: Any] = [
        "version": 2,
        "runs": names.map { ["id": $0.run, "routeId": $0.route, "routeHash": $0.hash, "name": String(repeating: "n", count: padding)] },
        "routes": names.map { ["id": $0.route, "hash": $0.hash, "polyline": "line"] },
    ]
    return try #require(PreparedRunSetDocument(JSONSerialization.data(withJSONObject: document)))
}

private func context(_ document: PreparedRunSetDocument) -> WatchLinkContext {
    WatchLinkContext(
        accountId: "a", generatedAtMs: 1, preparedRunsJSON: nil, preparedRunSetJSON: document.contextJSON,
        settings: WatchLinkContext.signedOut.settings
    )
}

@Test func theContextHoldsOnlyTheDocumentsOfTheNewestRead() throws {
    let set = try runSet([("r", "route", "h")])
    var plan = WatchPlanDocuments()
    func sends(_ plan: WatchPlanDocuments, at time: Int64, nextRuns: Bool, runSet: Bool) -> Bool {
        plan.outgoing?.readAtMs == time && plan.outgoing?.nextRunsJSON == (nextRuns ? runs : nil)
            && plan.outgoing?.runSetJSON == (runSet ? set.contextJSON : nil)
    }
    #expect(plan.outgoing == nil)
    plan.readNextRuns(runs, atMs: 10)
    plan.readRunSet(set, atMs: 10)
    #expect(sends(plan, at: 10, nextRuns: true, runSet: true))
    var second = plan
    plan.readNextRuns(runs, atMs: 20)
    #expect(sends(plan, at: 20, nextRuns: true, runSet: false))
    // The old set still names the routes of the runs on the phone.
    #expect(plan.runSet == set)
    second.readRunSet(set, atMs: 30)
    #expect(sends(second, at: 30, nextRuns: false, runSet: true))
    #expect(try JSONDecoder().decode(WatchPlanDocuments.self, from: JSONEncoder().encode(second)) == second)
}

@Test func eachLineOfTheSentRunsGoesInOneFile() throws {
    let set = try runSet([("r1", "a", "h1"), ("r2", "b", "h1"), ("r3", "c", "h2")])
    #expect(set.routeFiles(in: context(set)).map(\.metadata.hash) == ["h1", "h2"])
}

@Test func aRunThatDoesNotFitSendsNoRoute() throws {
    let set = try runSet([("r1", "a", "h1"), ("r2", "b", "h2"), ("r3", "c", "h3")], padding: 500)
    let full = context(set)
    let size = try #require(WatchLinkEnvelope.encode(.context(full))).count
    let fitted = try #require(full.fitted(maxBytes: size - 100))
    #expect(set.routeFiles(in: fitted).map(\.metadata.hash) == ["h1", "h2"])
    var version1 = full
    version1.preparedRunSetJSON = nil
    #expect(set.routeFiles(in: version1).isEmpty)
}

/// The runs `a` and `b` with a power target and a heart rate target, or only `a`.
private func planned(_ ids: [String], cpSource: String?, watts: Int) throws -> PreparedRunSetDocument {
    var document: [String: Any] = ["version": 2, "today": "2026-12-23", "routes": [Any](), "runs": ids.map { id -> [String: Any] in
        ["id": "sr.\(id).1", "scheduledRunId": id, "date": "2026-12-24", "steps": [
            ["name": "Rep", "target": ["type": "power", "minWatts": watts, "maxWatts": watts + 10]],
            ["name": "Easy", "target": ["type": "heartRate", "minBeatsPerMinute": 120, "maxBeatsPerMinute": 140]],
        ]]
    }]
    document["cpSource"] = cpSource
    return try #require(PreparedRunSetDocument(JSONSerialization.data(withJSONObject: document)))
}

private struct PlannedTargets: Decodable {
    struct Run: Decodable { let scheduledRunId: String; let steps: [Step] }
    struct Step: Decodable { let name: String; let target: Target }
    struct Target: Decodable { let type: String; let minWatts: Int? }
    let cpSource: String?
    let runs: [Run]

    /// The kind of each target of `run`, with the lowest watts of a power target.
    func targets(_ run: String) -> [String] {
        runs.first { $0.scheduledRunId == run }?.steps.map { $0.target.type + ($0.target.minWatts.map { " \($0)" } ?? "") } ?? []
    }
}

/// The document has one power source, so a run of an earlier document cannot bring targets of another one.
@Test(arguments: [
    ("pod", "pod", ["power 300", "heartRate"]), ("pod", "watch", ["none", "heartRate"]), (nil, "watch", ["none", "heartRate"]),
    ("pod", nil, ["power 300", "heartRate"]), (nil, nil, ["power 300", "heartRate"]),
] as [(String?, String?, [String])])
func aKeptRunHasNoPowerTargetsOfAnotherSource(before: String?, after: String?, targets: [String]) throws {
    var plan = WatchPlanDocuments()
    let unreadable = UnreadablePlanItems(runIds: ["b"])
    plan.readRunSet(try planned(["a", "b"], cpSource: before, watts: 300), atMs: 10)
    plan.readRunSet(try planned(["a"], cpSource: after, watts: 270), atMs: 20, unreadable: unreadable)
    let sent = try JSONDecoder().decode(PlannedTargets.self, from: try #require(plan.outgoing?.runSetJSON))
    #expect(sent.cpSource == after)
    #expect(sent.targets("a") == ["power 270", "heartRate"])
    #expect(sent.targets("b") == targets)
    #expect(sent.runs.last?.steps.map(\.name) == ["Rep", "Easy"])
}
