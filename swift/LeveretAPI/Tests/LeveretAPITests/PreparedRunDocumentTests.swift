import Foundation
import LeveretAPI
import Testing

private let vectors = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors")

private func vector(_ name: String) throws -> Data {
    try Data(contentsOf: vectors.appendingPathComponent(name))
}

private typealias RunSet = Components.Schemas.PreparedRunSet

@Test func aDocumentOfEachVersionGivesARunSet() throws {
    let second = try #require(RunSet.decode(vector("prepared-run-set.json"), today: "2026-12-24"))
    #expect(second.today == "2026-12-23")
    #expect(second.serverMs == second.generatedAt)
    #expect(second.runs.first?.routeId == "route_heath")
    #expect(second.routes.count == 1)

    let data = try vector("prepared-runs.json")
    let old = try JSONDecoder().decode(Components.Schemas.PreparedRuns.self, from: data)
    let first = try #require(RunSet.decode(data, today: "2026-12-24"))
    #expect(first.serverMs == nil)
    #expect(first.today == "2026-12-24")
    #expect(first.routes.isEmpty)
    #expect(first.runs.map(\.id) == old.runs.map(\.id))
    #expect(first.runs.map(\.date) == old.runs.map(\.date))
    #expect(first.runs.map(\.steps) == old.runs.map(\.steps))
    #expect(first.runs.allSatisfy { $0.routeId == nil && $0.routeHash == nil })
}

@Test(arguments: ["", "{}", "[]", #"{"version":3,"runs":[]}"#, #"{"version":2,"runs":[{"id":"a"}]}"#])
func aBadDocumentGivesNoRunSet(text: String) {
    #expect(RunSet.decode(Data(text.utf8), today: "2026-12-24") == nil)
}

@Test func aVersion1DocumentKeepsTheRoutesOfTheSameRuns() throws {
    let cached = try #require(RunSet.decode(vector("prepared-run-set.json"), today: "2026-12-23"))
    let old = Data(#"""
    {"version":1,"runs":[
      {"version":1,"id":"sr.week-52-wed.3","name":"Reps","date":"2026-12-23","steps":[]},
      {"version":1,"id":"sr.week-52-wed.4","name":"Reps","date":"2026-12-23","steps":[]}
    ]}
    """#.utf8)
    let merged = try #require(RunSet.decode(old, today: "2026-12-23", keepingRoutesOf: cached))
    #expect(merged.runs.map(\.routeId) == ["route_heath", nil])
    #expect(merged.runs.map(\.routeHash) == ["d1783bdef45cfcee", nil])
}

/// An older server sends no source of the critical power, and a later one can send a source that this build does not know.
@Test(arguments: [nil, #""treadmill""#, "7", "null"])
func aDocumentWithoutAKnownPowerSourceKeepsItsRuns(source: String?) throws {
    var document = try #require(try JSONSerialization.jsonObject(with: vector("prepared-run-set.json")) as? [String: Any])
    document["cpSource"] = try source.map { try JSONSerialization.jsonObject(with: Data($0.utf8), options: .fragmentsAllowed) }
    let runs = try #require(RunSet.decode(JSONSerialization.data(withJSONObject: document), today: "2026-12-23"))
    #expect(runs.cpSource == nil && runs.cpWatts == 280)
    #expect(runs.runs.count == 2 && runs.routes.count == 1)
}
