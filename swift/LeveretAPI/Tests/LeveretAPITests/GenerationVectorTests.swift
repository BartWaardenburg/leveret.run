import Foundation
import LeveretAPI
import Testing

/// The requests and answers of the generation endpoints. `apps/api/test/generationApi.test.ts` compares this
/// vector with the answers of the API.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/generation-api.json")

private func dictionary(_ data: Data) throws -> NSDictionary {
    try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
}

/// Decodes one part of a call and encodes the value again. A field that the type does not know makes a difference.
@discardableResult
private func roundTrip<Value: Codable>(_ type: Value.Type, _ part: String, of name: String) throws -> Value {
    let vector = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL)) as? [String: [String: Any]]
    )
    let data = try JSONSerialization.data(withJSONObject: try #require(vector[name]?[part]))
    let value = try JSONDecoder().decode(type, from: data)
    #expect(try dictionary(JSONEncoder().encode(value)) == dictionary(data), "\(name) \(part)")
    return value
}

private typealias Schemas = Components.Schemas

@Test func theSuggestionsDecodeWithAndWithoutACriticalPower() throws {
    let empty = try roundTrip(Schemas.TodaySuggestionDocument.self, "response", of: "suggestForNewRunner")
    #expect(empty.form == nil && empty.weekLoadLeft == nil)
    #expect(empty.candidates.allSatisfy { $0.steps.isEmpty && $0.totals.load == nil })
    let trained = try roundTrip(Schemas.TodaySuggestionDocument.self, "response", of: "suggestForToday")
    #expect(trained.form != nil && trained.weekLoadLeft != nil)
    #expect(trained.candidates.allSatisfy { !$0.steps.isEmpty })
    let request = try roundTrip(Schemas.TodaySuggestionRequest.self, "request", of: "suggestForToday")
    #expect(request.date == trained.date)
}

@Test func theGeneratedPlansDecode() throws {
    let preview = try roundTrip(Schemas.GeneratePlanResponse.self, "response", of: "previewPlan")
    #expect(!preview.applied)
    let applied = try roundTrip(Schemas.GeneratePlanResponse.self, "response", of: "applyPlan")
    #expect(applied.applied && applied.applyToken == preview.applyToken)
    #expect(applied.plan.goalRace.name == "City 10" && applied.plan.revision == 2)
    #expect(applied.plan.generation?.stale == false)
    let request = try roundTrip(Schemas.GeneratePlanRequest.self, "request", of: "applyPlan")
    #expect(request.applyToken == preview.applyToken)
    #expect(try roundTrip(Schemas.GeneratePlanRequest.self, "request", of: "previewPlan").applyToken == nil)
    try roundTrip(Schemas.GeneratePlanResponse.self, "response", of: "previewNextPlan")
}

@Test func theRunsOfThePlanDecode() throws {
    let list = try roundTrip(Schemas.ScheduledRunListDocument.self, "response", of: "listScheduledRuns")
    #expect(list.runs.allSatisfy { $0.origin == .plan })
    #expect(list.runs.filter { $0.locked == true }.count == 1)
    let request = try roundTrip(Schemas.PutScheduledRunRequest.self, "request", of: "lockRun")
    #expect(request.locked == true)
}
