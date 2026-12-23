import Foundation
import LeveretAPI
import Testing

/// The shared vector of version 2 in `packages/contract/vectors`.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/prepared-run-set.json")

private func expectVectorContent(_ document: Components.Schemas.PreparedRunSet) throws {
    #expect(document.version == ._2)
    #expect(document.today == "2026-12-23")
    #expect(document.cpWatts == 280)
    #expect(document.cpSource == .pod)
    #expect(document.display?.changeSeq == 12)
    #expect(document.display?.distanceUnit == .mi)
    #expect(document.display?.powerDisplay == .percentCp)
    #expect(document.halfMarathonGoalSec == 5880)
    #expect(document.runs.map(\.id) == ["sr.week-52-wed.3", "sr.week-52-sun.1"])
    let first = try #require(document.runs.first)
    #expect(first.scheduledRunId == "week-52-wed")
    #expect(first.family == .reps)
    #expect(first.steps.count == 5)
    #expect(first.plannedSeconds == 1500)
    #expect(document.runs.last?.routeHash == nil)
    let route = try #require(document.routes.first)
    #expect(first.routeHash == route.hash)
    #expect(first.routeId == route.id)
}

@Test func theGeneratedTypesDecodeThePreparedRunSet() throws {
    let data = try Data(contentsOf: vectorURL)
    try expectVectorContent(JSONDecoder().decode(Components.Schemas.PreparedRunSet.self, from: data))
}

/// A later server adds fields. An installed watch build must keep its runs and routes.
@Test func anUnknownFieldAtEachLevelDecodes() throws {
    let data = try Data(contentsOf: vectorURL)
    var document = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    let extend = { (item: [String: Any]) in item.merging(["laterField": ["nested": true]]) { old, _ in old } }
    document["runs"] = try #require(document["runs"] as? [[String: Any]]).map(extend)
    document["routes"] = try #require(document["routes"] as? [[String: Any]]).map(extend)
    document["display"] = try extend(#require(document["display"] as? [String: Any]))
    document["laterField"] = 1
    let extended = try JSONSerialization.data(withJSONObject: document)
    try expectVectorContent(JSONDecoder().decode(Components.Schemas.PreparedRunSet.self, from: extended))
}

/// A later server can have a unit that this build does not know. The runs must stay.
@Test func anUnknownDisplayKeepsTheRuns() throws {
    let data = try Data(contentsOf: vectorURL)
    var document = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    document["display"] = ["changeSeq": 13, "distanceUnit": "furlong", "powerDisplay": "watts"]
    let read = { (body: [String: Any]) throws in
        Components.Schemas.PreparedRunSet.decode(try JSONSerialization.data(withJSONObject: body), today: "2026-12-23")
    }
    let decoded = try #require(try read(document))
    #expect(decoded.runs.count == 2)
    #expect(decoded.display == nil)
    #expect(decoded.cpSource == .pod)
    document["cpSource"] = "treadmill"
    #expect(try read(document)?.runs.count == 2)
}
