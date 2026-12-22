import Foundation
import LeveretCore
import Testing

private typealias Edits = PlanEditsMigration.StoredEdits

private let today = "2026-12-22"

private func write(_ operation: ScheduledRunOperation?) -> ScheduledRunWrite? {
    if case let .put(_, write)? = operation { write } else { nil }
}

private func writes(_ edits: Edits, routes: Set<String> = []) -> [ScheduledRunWrite] {
    PlanEditsMigration.plan(edits, today: today, routeIds: routes).operations.compactMap(write)
}

/// The write rules of the server for creates: a deleted run and a changed run refuse, and equal content is a repeat.
private actor FakeServer {
    private(set) var stored: [String: ScheduledRunWrite] = [:]
    private(set) var requests = 0
    var deleted: Set<String> = []
    var isOffline = false
    var refused: Set<String> = []

    func delete(_ id: String) { stored[id] = nil; deleted.insert(id) }
    func setOffline(_ value: Bool) { isOffline = value }
    func refuse(_ id: String) { refused.insert(id) }
    func move(_ id: String, to date: String) { stored[id]?.date = date }

    func batch(_ operations: [ScheduledRunOperation]) -> PlanEditsMigration.WriteResult {
        requests += 1
        if isOffline { return .unavailable }
        var next = stored
        for operation in operations {
            guard case let .put(id, write) = operation else { return .refused("Not a put") }
            if deleted.contains(id) { return .conflict }
            if let present = next[id], present != write { return .conflict }
            if refused.contains(id) { return .refused("Workout not valid") }
            next[id] = write
        }
        stored = next
        return .saved
    }
}

@Test(arguments: [
    ("easy-45", "easy", ["minutes": 45.0]), ("easy-60", "easy", ["minutes": 60]),
    ("reps-5x3", "reps-vo2", ["count": 5, "workSeconds": 180]), ("reps-6x800", "reps-distance", [:]),
    ("steady-3x10", "steady-reps", [:]), ("long-18", "long", ["km": 18]), ("long-24", "long", ["km": 24]), ("test-3-12", "cp-test", [:]),
])
func eachStoredWorkoutBecomesItsTemplate(workout: String, template: String, values: [String: Double]) {
    let edits = Edits(added: [.init(id: "local-\(workout)-2026-12-24", date: "2026-12-24")])
    let plan = PlanEditsMigration.plan(edits, today: today, routeIds: [])
    #expect(plan.unknownIds.isEmpty)
    #expect(plan.operations == [
        .put(
            id: PlanEditsMigration.identifier(localId: "local-\(workout)-2026-12-24"),
            ScheduledRunWrite(date: "2026-12-24", source: .template(templateId: template, values: values))
        ),
    ])
}

@Test func theIdentifierIsStableAndValidForTheServer() {
    let id = PlanEditsMigration.identifier(localId: "local-easy-45-2026-12-24")
    #expect(id == PlanEditsMigration.identifier(localId: "local-easy-45-2026-12-24"))
    #expect(id.hasPrefix("mig-") && id.count == 28)
    #expect(id != PlanEditsMigration.identifier(localId: "local-easy-45-2026-12-25"))
}

@Test func anEmptyInputGivesNoRequest() async {
    let plan = PlanEditsMigration.plan(Edits(), today: today, routeIds: [])
    #expect(plan.operations.isEmpty)
    let server = FakeServer()
    let outcome = await PlanEditsMigration.run(plan) { await server.batch($0) }
    #expect(outcome == .finished(keepsEdits: false, messages: []))
    #expect(await server.requests == 0)
}

@Test func anUnknownWorkoutIsLeftOutAndNamed() {
    let edits = Edits(added: [.init(id: "local-hills-2026-12-24", date: "2026-12-24"), .init(id: "odd", date: "2026-12-24")])
    let plan = PlanEditsMigration.plan(edits, today: today, routeIds: [])
    #expect(plan.operations.isEmpty && plan.unknownIds == ["local-hills-2026-12-24", "odd"])
}

@Test func onlyTheLastTwoWeeksAndTheFutureMove() {
    let edits = Edits(added: ["2026-12-07", "2026-12-08", "2027-02-01"].map { .init(id: "local-easy-45-\($0)", date: $0) })
    #expect(writes(edits).map(\.date) == ["2026-12-08", "2027-02-01"])
}

@Test func aMovedEntryKeepsItsNewDay() {
    let edits = Edits(movedTo: ["local-easy-60-2026-12-24": "2026-12-26"], added: [
        .init(id: "local-easy-45-2026-12-24", date: "2026-12-25"), .init(id: "local-easy-60-2026-12-24", date: "2026-12-24"),
    ])
    #expect(writes(edits).map(\.date) == ["2026-12-25", "2026-12-26"])
}

@Test func aSkippedEntryStaysSkipped() {
    let edits = Edits(skipped: ["2026-12-24"], added: [
        .init(id: "local-easy-45-2026-12-24", date: "2026-12-24"), .init(id: "local-easy-60-2026-12-25", date: "2026-12-25"),
    ])
    #expect(writes(edits).map(\.isSkipped) == [true, false])
}

@Test func theSkipFollowsTheWorkoutThatMovedAway() {
    // The runner skipped the workout of the 24th and swapped it with the workout of the 25th. The mark stayed on the 24th.
    let swapped = Edits(skipped: ["2026-12-24"], added: [
        .init(id: "local-easy-45-2026-12-24", date: "2026-12-25"), .init(id: "local-long-18-2026-12-25", date: "2026-12-24"),
    ])
    #expect(writes(swapped).map(\.isSkipped) == [true, false])
    // The runner moved the workout first and then skipped it on its new day.
    let later = Edits(skipped: ["2026-12-25"], added: [.init(id: "local-easy-45-2026-12-24", date: "2026-12-25")])
    #expect(writes(later).map(\.isSkipped) == [true])
    // A new workout on the old day cleared the mark, so a mark on that day belongs to the new workout.
    let refilled = Edits(skipped: ["2026-12-24"], added: [
        .init(id: "local-easy-45-2026-12-24", date: "2026-12-26"), .init(id: "local-long-18-2026-12-24", date: "2026-12-24"),
    ])
    #expect(writes(refilled).map(\.isSkipped) == [false, true])
}

@Test func aRouteMovesOnlyWhenTheServerHasIt() {
    let ids = ["local-easy-45-2026-12-24", "local-easy-60-2026-12-25"]
    let edits = Edits(added: [.init(id: ids[0], date: "2026-12-24"), .init(id: ids[1], date: "2026-12-25")], routeFor: [ids[0]: "heath", ids[1]: "gone"])
    #expect(writes(edits, routes: ["heath"]).map(\.routeId) == ["heath", nil])
}

@Test func theEditsOfAServerRunAreLeftOut() {
    let edits = Edits(skipped: ["2026-12-23"], movedTo: ["prepared-2026-12-23": "2026-12-24"], routeFor: ["prepared-2026-12-23": "heath"])
    let plan = PlanEditsMigration.plan(edits, today: today, routeIds: ["heath"])
    #expect(plan.operations.isEmpty && plan.unknownIds.isEmpty)
}

@Test func twoEntriesWithOneLocalIdentifierGetTwoRuns() {
    let id = "local-easy-45-2026-12-24"
    let operations = PlanEditsMigration.plan(Edits(added: [.init(id: id, date: "2026-12-26"), .init(id: id, date: "2026-12-24")]), today: today, routeIds: []).operations
    #expect(operations.count == 2 && Set(operations.map(\.id)).count == 2)
}

private let twoRuns = Edits(added: [
    .init(id: "local-easy-45-2026-12-24", date: "2026-12-24"), .init(id: "local-long-18-2026-12-26", date: "2026-12-26"),
])

@Test func aRepeatWritesTheSameRuns() async {
    let server = FakeServer()
    let plan = PlanEditsMigration.plan(twoRuns, today: today, routeIds: [])
    for _ in 0..<2 {
        #expect(await PlanEditsMigration.run(plan) { await server.batch($0) } == .finished(keepsEdits: false, messages: []))
        #expect(await server.stored.count == 2)
    }
}

@Test func aRepeatAfterADeleteEndsAndLeavesTheRunDeleted() async {
    let server = FakeServer()
    let plan = PlanEditsMigration.plan(twoRuns, today: today, routeIds: [])
    await server.delete(plan.operations[0].id)
    guard case .finished(true, _) = await PlanEditsMigration.run(plan, send: { await server.batch($0) }) else {
        Issue.record("The migration did not finish")
        return
    }
    #expect(await Set(server.stored.keys) == [plan.operations[1].id])
}

@Test func aRepeatKeepsALaterChangeOfAnotherDevice() async {
    let server = FakeServer()
    let plan = PlanEditsMigration.plan(twoRuns, today: today, routeIds: [])
    _ = await PlanEditsMigration.run(plan) { await server.batch($0) }
    await server.move(plan.operations[0].id, to: "2026-12-28")
    _ = await PlanEditsMigration.run(plan) { await server.batch($0) }
    #expect(await server.stored[plan.operations[0].id]?.date == "2026-12-28")
}

@Test func withoutAConnectionTheMigrationTriesAgain() async {
    let server = FakeServer()
    await server.setOffline(true)
    let plan = PlanEditsMigration.plan(twoRuns, today: today, routeIds: [])
    #expect(await PlanEditsMigration.run(plan) { await server.batch($0) } == .retry)
    await server.setOffline(false)
    #expect(await PlanEditsMigration.run(plan) { await server.batch($0) } == .finished(keepsEdits: false, messages: []))
}

@Test func aRefusedRunDoesNotStopTheOthers() async {
    let server = FakeServer()
    let plan = PlanEditsMigration.plan(twoRuns, today: today, routeIds: [])
    await server.refuse(plan.operations[0].id)
    #expect(await PlanEditsMigration.run(plan) { await server.batch($0) } == .finished(keepsEdits: true, messages: ["Workout not valid"]))
    #expect(await Set(server.stored.keys) == [plan.operations[1].id])
}

@Test func theStoredFormOfTheEarlierBuildDecodes() throws {
    let json = #"{"skipped":["2026-12-24"],"movedTo":{},"added":[{"id":"local-easy-45-2026-12-24","name":"Easy 45","date":"2026-12-24","family":"easy","steps":[],"isOnServer":false}]}"#
    let edits = try JSONDecoder().decode(PlanEditsMigration.StoredEdits.self, from: Data(json.utf8))
    #expect(writes(edits).map(\.isSkipped) == [true])
}
