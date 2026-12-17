import Foundation
import LeveretCore
import Testing

private func decode<Value: Decodable>(_ type: Value.Type, _ json: String) throws -> Value {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

@Test func aTrainingPlanDocumentDecodesEveryField() throws {
    let json = """
    {"version":1,"plan":{
      "goalRace":{"name":"Dam tot Dam","date":"2027-03-14","distanceKm":16.1,"targetMinSec":4200,"targetMaxSec":4380},
      "blockWeeks":[{"weekNumber":1,"startDate":"2026-12-14","phase":"base","loadBudget":320,"longRunKm":14,"isDeload":false,"isBRace":false}],
      "adaptations":[{"id":"a1","kind":"missed_week","startDate":"2026-12-21","endDate":"2026-12-27","capacityPct":0}],
      "updatedAt":1797489657033,"changeSeq":7}}
    """
    let document = try decode(TrainingPlanDocument.self, json)
    let plan = try #require(document.plan)
    #expect(plan.goalRace?.name == "Dam tot Dam")
    #expect(plan.blockWeeks.first?.phase == .base)
    #expect(plan.adaptations.first?.kind == .missedWeek)
    #expect(plan.adaptations.first?.note == nil)
    #expect(plan.updatedAt == 1_797_489_657_033)
    #expect(plan.changeSeq == 7)
}

@Test func aNullPlanAndANullGoalRaceDecode() throws {
    #expect(try decode(TrainingPlanDocument.self, #"{"version":1,"plan":null}"#).plan == nil)
    let json = #"{"version":1,"plan":{"goalRace":null,"blockWeeks":[],"adaptations":[],"updatedAt":0,"changeSeq":0}}"#
    let plan = try #require(try decode(TrainingPlanDocument.self, json).plan)
    #expect(plan.goalRace == nil)
}

@Test func aPlanUpdateSendsANullGoalRace() throws {
    let update = TrainingPlanUpdate(goalRace: nil, blockWeeks: [], adaptations: [])
    let text = String(decoding: try JSONEncoder().encode(update), as: UTF8.self)
    #expect(text.contains(#""goalRace":null"#))
}

@Test func accountSessionsDecode() throws {
    let json = """
    {"version":1,"sessions":[
      {"id":"s1","label":"iPhone","scope":"full","createdAt":1,"lastSeenAt":2,"current":true},
      {"id":"s2","label":"Apple Watch Ultra","scope":"watch","createdAt":3,"lastSeenAt":4,"current":false}]}
    """
    let document = try decode(AccountSessionsDocument.self, json)
    #expect(document.sessions.map(\.scope) == [.full, .watch])
    #expect(document.sessions.first?.current == true)
    #expect(try decode(RevokeSessionResponse.self, #"{"version":1,"revokedSessionId":"s2"}"#).revokedSessionId == "s2")
}

@Test func aDeletionStatusDecodesWithAndWithoutASchedule() throws {
    let counts = #""counts":{"runs":214,"routes":6,"stretches":3,"shoes":4,"sessions":1}"#
    let idle = try decode(AccountDeletionStatus.self, #"{"version":1,"scheduledFor":null,\#(counts)}"#)
    #expect(idle.scheduledFor == nil)
    #expect(idle.scheduledDate == nil)
    #expect(idle.counts.summary == "214 runs · 6 routes · 3 stretches · 4 shoes · 1 session")

    let pending = try decode(AccountDeletionStatus.self, #"{"version":1,"scheduledFor":"2026-12-31T00:00:00.000Z",\#(counts)}"#)
    #expect(pending.scheduledDate == AccountDeletionStatus.parse("2026-12-31T00:00:00Z"))
    #expect(pending.scheduledDate != nil)
}

@Test func theExportHeaderReadsTheVersionAndTheTime() throws {
    let header = try decode(AccountExportHeader.self, #"{"version":1,"exportedAt":"2026-12-17T08:00:00.000Z","runs":[]}"#)
    #expect(header.exportedAt == "2026-12-17T08:00:00.000Z")
}
