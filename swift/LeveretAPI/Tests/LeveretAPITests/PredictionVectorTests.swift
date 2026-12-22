import Foundation
import LeveretAPI
import Testing

/// The answers of `GET /prediction`. `apps/api/test/predictionApi.test.ts` compares this vector with the
/// answers of the API.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/prediction.json")

private typealias Document = Components.Schemas.PredictionDocument

/// Decodes one document of the vector and encodes it again. A field that the type does not know makes a
/// difference.
private func document(_ name: String) throws -> Document {
    let vector = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL)) as? [String: NSDictionary]
    )
    let expected = try #require(vector[name])
    let value = try JSONDecoder().decode(Document.self, from: JSONSerialization.data(withJSONObject: expected))
    let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? NSDictionary
    #expect(encoded == expected, "\(name)")
    return value
}

@Test func aRefusedPredictionDecodes() throws {
    let noCp = try document("noCp")
    #expect(noCp.refusal == .noCp)
    #expect(noCp.cpWatts == nil)
    #expect(noCp.cpSource == nil)
    #expect(noCp.backtest.medianAbsErrorPct == nil)
    let notCalibrated = try document("notCalibrated")
    #expect(notCalibrated.refusal == .notCalibrated)
    #expect(notCalibrated.cpWatts == 276)
}

@Test func aPredictionWithoutAGoalDecodes() throws {
    let value = try document("withoutGoal")
    #expect(value.refusal == nil)
    #expect(value.goalRace == nil)
    #expect(value.goal == nil)
    #expect(value.target == nil)
    #expect(value.standard.count == 4)
    #expect(value.standard.first?.riegelSeconds == nil)
    #expect(value.standard.first?.danielsSeconds == nil)
}

@Test func aPredictionWithAGoalAndARaceDecodes() throws {
    let value = try document("withGoal")
    #expect(value.cpSource == .manual)
    #expect(value.goalRace?.name == "Goal")
    #expect(value.goal?.riegelSeconds != nil)
    #expect(value.goal?.danielsSeconds != nil)
    #expect(value.target?.targetSeconds == 6500)
    #expect(value.history.first?.runId == "run-6")
    #expect(value.history.last?.runId == nil)
    #expect(value.backtest.rows.map(\.runId) == ["run-25"])
    #expect(value.backtest.medianAbsErrorPct != nil)
}
