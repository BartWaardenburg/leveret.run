import Foundation
import HTTPTypes
import LeveretAPI
import OpenAPIRuntime
import Testing

/// The shared vector in `packages/contract/vectors`. The TypeScript tests decode the same file with the Effect schema.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/prepared-runs.json")

private struct VectorTransport: ClientTransport {
    let body: Data

    func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        guard request.method == .get, request.path == "/runs/next" else {
            return (HTTPResponse(status: .notFound), nil)
        }
        var fields = HTTPFields()
        fields[.contentType] = "application/json"
        return (HTTPResponse(status: .ok, headerFields: fields), HTTPBody(self.body))
    }
}

private func expectVectorContent(_ document: Components.Schemas.PreparedRuns) throws {
    #expect(document.version == ._1)
    let run = try #require(document.runs.first)
    #expect(run.version == ._1)
    #expect(run.date == "2026-12-16")
    #expect(run.steps.count == 7)
    #expect(run.steps.map(\.kind) == [.warmUp, .work, .recovery, .work, .recovery, .work, .coolDown])

    let warmUp = try #require(run.steps.first)
    #expect(warmUp.end == .TimeEnd(.init(_type: .time, seconds: 600)))
    #expect(warmUp.target == .PowerTarget(.init(_type: .power, minWatts: 190, maxWatts: 220)))

    let firstRep = run.steps[1]
    #expect(firstRep.end == .DistanceEnd(.init(_type: .distance, meters: 800)))
    #expect(firstRep.target == .PaceTarget(.init(_type: .pace, minSecondsPerKilometer: 225, maxSecondsPerKilometer: 235)))

    #expect(run.steps[2].target == .HeartRateTarget(.init(_type: .heartRate, minBeatsPerMinute: 110, maxBeatsPerMinute: 140)))
    #expect(run.steps[4].target == .NoTarget(.init(_type: .none)))

    let coolDown = try #require(run.steps.last)
    #expect(coolDown.end == .ButtonEnd(.init(_type: .button)))
}

@Test func generatedTypesDecodeTheSharedVector() throws {
    let data = try Data(contentsOf: vectorURL)
    let document = try JSONDecoder().decode(Components.Schemas.PreparedRuns.self, from: data)
    try expectVectorContent(document)
}

@Test func generatedClientReadsTheNextRuns() async throws {
    let data = try Data(contentsOf: vectorURL)
    let client = Client(
        serverURL: try #require(URL(string: "https://api.example.com")),
        transport: VectorTransport(body: data)
    )
    let response = try await client.runs_next()
    let document = try response.ok.body.json
    try expectVectorContent(document)
}

@Test func generatedTypesRejectAnUnknownVersion() throws {
    let text = #"{"version": 2, "runs": []}"#
    #expect(throws: DecodingError.self) {
        try JSONDecoder().decode(Components.Schemas.PreparedRuns.self, from: Data(text.utf8))
    }
}

@Test func generatedTypesRejectAnUnknownEndCondition() throws {
    let text = #"{"type": "laps", "count": 3}"#
    #expect(throws: (any Error).self) {
        try JSONDecoder().decode(Components.Schemas.StepEnd.self, from: Data(text.utf8))
    }
}
