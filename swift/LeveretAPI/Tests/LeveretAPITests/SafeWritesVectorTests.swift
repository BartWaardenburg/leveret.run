import Foundation
import LeveretAPI
import Testing

/// The writes that a client can repeat. `apps/api/test/safeWritesVector.test.ts` compares this vector with
/// the answers of the API.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/safe-writes.json")

private func vectorPart(_ part: String, of name: String) throws -> Data {
    let vector = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL)) as? [String: [String: Any]]
    )
    return try JSONSerialization.data(withJSONObject: try #require(vector[name]?[part]))
}

private func dictionary(_ data: Data) throws -> NSDictionary {
    try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
}

/// Decodes a request and encodes it again. A field that the type does not know makes a difference.
private func request<Value: Codable>(_ type: Value.Type, of name: String) throws -> Value {
    let data = try vectorPart("request", of: name)
    let value = try JSONDecoder().decode(type, from: data)
    #expect(try dictionary(JSONEncoder().encode(value)) == dictionary(data), "\(name)")
    return value
}

private typealias Schemas = Components.Schemas

@Test func theCreateRequestsKeepTheirIdentifier() throws {
    #expect(try request(Schemas.CreateRouteRequest.self, of: "createRoute").id == "route-of-client")
    #expect(try request(Schemas.CreateShoeRequest.self, of: "createShoe").id == "shoe-of-client")
    #expect(try request(Schemas.CreateStretchRequest.self, of: "createStretch").id == "stretch-of-client")
}

@Test func theChangesSendTheirBase() throws {
    #expect(try request(Schemas.PutTrainingPlanRequest.self, of: "createPlan").baseRevision == 0)
    #expect(try request(Schemas.UpdateRunRequest.self, of: "editRun").baseChangeSeq == 1)
    #expect(try request(Schemas.UpdateSettingsRequest.self, of: "editSettings").baseChangeSeq == 0)
}

@Test func aRefusedRepeatIsAConflict() throws {
    let refused = [
        "createPlanAgain", "createOtherRoute", "createOtherShoe", "createOtherStretch",
        "editRunFromOldNumber", "editSettingsFromOldNumber",
    ]
    for name in refused {
        let conflict = try JSONDecoder().decode(Schemas.ConflictErrorEncoded.self, from: vectorPart("response", of: name))
        #expect(!conflict.message.isEmpty, "\(name)")
    }
}
