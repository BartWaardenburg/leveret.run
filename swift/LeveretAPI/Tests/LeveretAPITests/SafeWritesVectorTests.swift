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

/// The value of `key` in an encoded request and in the vector request of `name`.
private func expectSends(_ key: String, _ value: some Encodable, asRequestOf name: String) throws {
    let sent = try dictionary(JSONEncoder().encode(value))[key] as? NSNumber
    let expected = try dictionary(vectorPart("request", of: name))[key] as? NSNumber
    #expect(sent != nil && sent == expected, "\(name) \(key)")
}

@Test func theCreateRequestsKeepTheirIdentifier() throws {
    #expect(try request(Schemas.CreateRouteRequest.self, of: "createRoute").id == "route-of-client")
    #expect(try request(Schemas.CreateShoeRequest.self, of: "createShoe").id == "shoe-of-client")
}

/// The generated types leave out the nullable fields, so these vector requests do not decode as a whole.
@Test func theChangesSendTheirBase() throws {
    let plan = Schemas.PutTrainingPlanRequest(blockWeeks: [], adaptations: [], baseRevision: 0)
    try expectSends("baseRevision", plan, asRequestOf: "createPlan")
    try expectSends("baseChangeSeq", Schemas.UpdateRunRequest(baseChangeSeq: 1), asRequestOf: "editRun")
}

@Test func aRefusedRepeatIsAConflict() throws {
    for name in ["createPlanAgain", "createOtherRoute", "createOtherShoe", "editRunFromOldNumber"] {
        let conflict = try JSONDecoder().decode(Schemas.ConflictErrorEncoded.self, from: vectorPart("response", of: name))
        #expect(!conflict.message.isEmpty, "\(name)")
    }
}
