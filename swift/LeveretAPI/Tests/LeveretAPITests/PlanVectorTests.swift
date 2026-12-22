import Foundation
import LeveretAPI
import Testing

/// The requests and answers of the plan endpoints. `apps/api/test/planVector.test.ts` compares this vector
/// with the answers of the API.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/plan-api.json")

/// The JSON of one part (`request` or `response`) of the call `name`.
private func vectorPart(_ part: String, of name: String) throws -> Data {
    let vector = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL)) as? [String: [String: Any]]
    )
    return try JSONSerialization.data(withJSONObject: try #require(vector[name]?[part]))
}

private func dictionary(_ data: Data) throws -> NSDictionary {
    try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
}

/// Decodes the vector and encodes the value again. A field that the type does not know makes a difference.
@discardableResult
private func roundTrip<Value: Codable>(_ type: Value.Type, _ part: String, of name: String) throws -> Value {
    let data = try vectorPart(part, of: name)
    let value = try JSONDecoder().decode(type, from: data)
    #expect(try dictionary(JSONEncoder().encode(value)) == dictionary(data), "\(name) \(part)")
    return value
}

private func expectEncodes(_ value: some Encodable, asRequestOf name: String) throws {
    #expect(try dictionary(JSONEncoder().encode(value)) == dictionary(vectorPart("request", of: name)), "\(name)")
}

private typealias Schemas = Components.Schemas

@Test func theWorkoutResponsesDecode() throws {
    let created = try roundTrip(Schemas.WorkoutResponse.self, "response", of: "createWorkout")
    #expect(created.workout.templateId == "reps-threshold")
    let plain = try roundTrip(Schemas.WorkoutResponse.self, "response", of: "createWorkoutWithoutTemplate")
    #expect(plain.workout.templateId == nil)
    try roundTrip(Schemas.WorkoutResponse.self, "response", of: "changeWorkout")
    let list = try roundTrip(Schemas.WorkoutListDocument.self, "response", of: "listWorkouts")
    #expect(list.workouts.map(\.id).sorted() == ["w-1", "w-2"])
    try roundTrip(Schemas.DeleteWorkoutResponse.self, "response", of: "deleteWorkout")
}

@Test func theCatalogueResponseDecodes() throws {
    let catalogue = try roundTrip(Schemas.WorkoutCatalogueDocument.self, "response", of: "listCatalogue")
    #expect(catalogue.cpWatts == 300)
    #expect(!catalogue.templates.isEmpty)
}

@Test func theScheduledRunResponsesDecode() throws {
    let saved = try roundTrip(Schemas.ScheduledRunResponse.self, "response", of: "scheduleRun")
    #expect(saved.run.routeId == "route_1")
    let template = try roundTrip(Schemas.ScheduledRunResponse.self, "response", of: "scheduleTemplate")
    #expect(template.run.routeId == nil)
    let linked = try roundTrip(Schemas.ScheduledRunResponse.self, "response", of: "linkRun")
    #expect(linked.run.runId == "run-1")
    let batch = try roundTrip(Schemas.ScheduledRunBatchResponse.self, "response", of: "writeBatch")
    #expect(batch.runs.map(\.id) == ["s-3", "s-1"])
    let list = try roundTrip(Schemas.ScheduledRunListDocument.self, "response", of: "listScheduledRuns")
    #expect(list.today == "2026-12-21")
    try roundTrip(Schemas.PreparedRunSet.self, "response", of: "listPreparedRuns")
    try roundTrip(Schemas.DeleteScheduledRunResponse.self, "response", of: "deleteScheduledRun")
    let planned = try roundTrip(Schemas.PlannedForRun.self, "response", of: "plannedForRun")
    #expect(planned.scheduledRunId == "s-2")
}

@Test func theVectorRequestsDecode() throws {
    try roundTrip(Schemas.PutWorkoutRequest.self, "request", of: "createWorkout")
    try roundTrip(Schemas.PutWorkoutRequest.self, "request", of: "createWorkoutWithoutTemplate")
    try roundTrip(Schemas.PutWorkoutRequest.self, "request", of: "changeWorkout")
    try roundTrip(Schemas.PutScheduledRunRequest.self, "request", of: "scheduleRun")
    try roundTrip(Schemas.PutScheduledRunRequest.self, "request", of: "scheduleTemplate")
    try roundTrip(Schemas.PutScheduledRunRequest.self, "request", of: "linkRun")
    try roundTrip(Schemas.ScheduledRunBatchRequest.self, "request", of: "writeBatch")
}

@Test func theWorkoutRequestsEncode() throws {
    let created = try roundTrip(Schemas.PutWorkoutRequest.self, "request", of: "createWorkout").workout
    try expectEncodes(
        Schemas.PutWorkoutRequest(workout: created, templateId: "reps-threshold", autoName: true),
        asRequestOf: "createWorkout"
    )
    let changed = try roundTrip(Schemas.PutWorkoutRequest.self, "request", of: "changeWorkout").workout
    try expectEncodes(
        Schemas.PutWorkoutRequest(workout: changed, autoName: true, baseRevision: 1), asRequestOf: "changeWorkout"
    )
}

@Test func theScheduledRunRequestsEncode() throws {
    let saved = Schemas.WorkoutSource.SavedWorkoutSource(.init(_type: .saved, workoutId: "w-1"))
    let easy = Schemas.WorkoutSource.TemplateSource(
        .init(_type: .template, templateId: "easy", values: .init(additionalProperties: ["minutes": 40]))
    )
    try expectEncodes(
        Schemas.PutScheduledRunRequest(date: "2026-12-22", source: saved, routeId: "route_1", status: .planned),
        asRequestOf: "scheduleRun"
    )
    try expectEncodes(
        Schemas.PutScheduledRunRequest(date: "2026-12-21", source: easy, status: .planned),
        asRequestOf: "scheduleTemplate"
    )
    try expectEncodes(
        Schemas.PutScheduledRunRequest(
            date: "2026-12-21", source: easy, status: .planned,
            link: .LinkRun(.init(_type: .run, runId: "run-1")), baseRevision: 1
        ),
        asRequestOf: "linkRun"
    )
    let batch = Schemas.ScheduledRunBatchRequest(operations: [
        .PutScheduledRunOperation(.init(
            _type: .put, id: "s-3", run: .init(date: "2026-12-23", source: saved, status: .planned)
        )),
        .PutScheduledRunOperation(.init(
            _type: .put, id: "s-1",
            run: .init(
                date: "2026-12-24", source: saved, routeId: "route_1", status: .planned,
                link: .UnlinkRun(.init(_type: .none)), baseRevision: 2
            )
        )),
        .DeleteScheduledRunOperation(.init(_type: .delete, id: "s-4", baseRevision: 1)),
    ])
    try expectEncodes(batch, asRequestOf: "writeBatch")
}
