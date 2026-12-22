import Foundation
import LeveretCore
import Testing

private func vector(_ name: String) throws -> Data {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() }
    return try Data(contentsOf: url.appendingPathComponent("packages/contract/vectors/\(name).json"))
}

private struct ScheduledList: Codable, Equatable { var runs: [ScheduledRun] }

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

@Test func theServerDocumentAndTheCacheDecodeAlike() throws {
    let list = try JSONDecoder().decode(ScheduledList.self, from: vector("scheduled-runs"))
    #expect(list.runs.count >= 3)
    let first = list.runs[0]
    #expect(first.name == "40 min easy" && first.status == .done && first.runId != nil && first.totals.km == 8)
    #expect(first.source == .template(templateId: "easy", values: ["minutes": 40]))
    #expect(first.steps == [PreparedStep(name: "Easy", kind: .work, end: .time(seconds: 2400), target: .power(minWatts: 204, maxWatts: 234))])
    #expect(list.runs[1].routeId == "route_0195b6e0" && list.runs[1].preparedRunId == "sr.0195b6e0-7c00-7000-8000-0000000000a2.1")
    #expect(try JSONDecoder().decode(ScheduledList.self, from: JSONEncoder().encode(list)) == list)
}

@Test func everyStepFormSurvivesTheCache() throws {
    let steps = [
        PreparedStep(name: "A", kind: .warmUp, end: .distance(meters: 800), target: .pace(minSecondsPerKilometer: 200, maxSecondsPerKilometer: 210)),
        PreparedStep(name: "B", kind: .recovery, end: .button, target: .heartRate(minBeatsPerMinute: 120, maxBeatsPerMinute: 140)),
        PreparedStep(name: "C", kind: .coolDown, end: .time(seconds: 60), target: .none),
    ]
    #expect(try JSONDecoder().decode(WireSteps.self, from: JSONEncoder().encode(WireSteps(wrappedValue: steps))).wrappedValue == steps)
}

@Test func aNewRunLeavesOutTheBaseRevisionAndTheRoute() throws {
    let write = ScheduledRunWrite(date: "2026-12-24", source: .template(templateId: "easy", values: [:]))
    #expect(try json(write) == #"{"date":"2026-12-24","source":{"templateId":"easy","type":"template","values":{}},"status":"planned"}"#)
    #expect(try json(ScheduledRunOperation.delete(id: "a", baseRevision: 2)) == #"{"baseRevision":2,"id":"a","type":"delete"}"#)
}

@Test func aChangeOfARunKeepsItsOtherValues() throws {
    let run = ScheduledRun(
        id: "a", date: "2026-12-24", source: .saved(workoutId: "w"), workout: WorkoutTitle(name: "Easy", family: .easy),
        routeId: "heath", status: .skipped, revision: 4
    )
    let operation = try #require(run.write { $0.isSkipped = false })
    #expect(try json(operation) == #"{"id":"a","run":{"baseRevision":4,"date":"2026-12-24","routeId":"heath","source":{"type":"saved","workoutId":"w"},"status":"planned"},"type":"put"}"#)
    let linked = try #require(run.write { $0.linkedRunId = "r1" })
    #expect(try json(linked).contains(#""link":{"runId":"r1","type":"run"}"#))
    var done = run
    done.status = .done
    #expect(done.write { $0.routeId = nil } == nil)
}

@Test func aParameterStaysInItsRange() {
    let minutes = TemplateParameter(key: "minutes", label: "Time", unit: .min, min: 20, max: 120, step: 5, default: 45)
    #expect(minutes.moved(45, by: 1) == 50 && minutes.moved(20, by: -1) == 20 && minutes.moved(118, by: 1) == 120)
    #expect(minutes.text(45) == "45")
}

@Test func theRunSetSplitsIntoAContextAndRouteFiles() throws {
    let source = try vector("prepared-run-set")
    let document = try #require(PreparedRunSetDocument(source))
    let context = try #require(JSONSerialization.jsonObject(with: document.contextJSON) as? [String: Any])
    #expect((context["routes"] as? [Any])?.isEmpty == true && (context["runs"] as? [Any])?.count == 2)
    #expect(document.routes.map(\.metadata) == [WatchRouteFile(routeId: "route_heath", hash: "d1783bdef45cfcee")])
    let route = try #require(JSONSerialization.jsonObject(with: document.routes[0].json) as? [String: Any])
    #expect(route["polyline"] as? String == "_p~iF~ps|U_ulLnnqC_mqNvxq`@")
    #expect(document.routeHashes == ["sr.week-52-wed.3": "d1783bdef45cfcee"])
    #expect(PreparedRunSetDocument(Data("{}".utf8)) == nil)
}

@Test func aLongRouteLeavesEveryRunInTheContext() throws {
    var set = try #require(JSONSerialization.jsonObject(with: vector("prepared-run-set")) as? [String: Any])
    set["routes"] = [["id": "long", "hash": "h", "name": "Long", "distanceM": 1, "polyline": String(repeating: "a", count: 90_000)]]
    let document = try #require(PreparedRunSetDocument(JSONSerialization.data(withJSONObject: set)))
    let settings = WatchAccountSettings(changeSeq: 1, distanceUnit: .km, powerDisplay: "watts", powerSmoothingSec: 3, autoPauseEasy: false, cpWatts: 280)
    let context = WatchLinkContext(accountId: "a", generatedAtMs: 0, preparedRunsJSON: nil, preparedRunSetJSON: document.contextJSON, settings: settings)
    let fitted = try #require(context.fitted(maxBytes: 60_000))
    #expect(fitted.preparedRunSetJSON == document.contextJSON)
}
