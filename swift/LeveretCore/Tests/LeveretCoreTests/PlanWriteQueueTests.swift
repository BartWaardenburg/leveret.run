import Foundation
import LeveretCore
import Testing

private let source = WorkoutSource.template(templateId: "easy", values: ["minutes": 45, "strides": 4])

private func put(_ id: String, _ date: String = "2026-12-22") -> ScheduledRunOperation {
    .put(id: id, ScheduledRunWrite(date: date, source: source, baseRevision: 1))
}

private func fail(_ write: PlanWrite, in queue: inout PlanWriteQueue) {
    begin(write, in: &queue)
    queue.finish(write, keepsForRetry: true)
}

private func begin(_ write: PlanWrite, in queue: inout PlanWriteQueue) {
    let started = queue.start(write)
    #expect(started)
}

@Test func eachFailedWriteStaysUntilItIsStoredOrDismissed() {
    var queue = PlanWriteQueue()
    let swap = PlanWrite([put("a"), put("b", "2026-12-23")])
    let link = PlanWrite([put("c")], then: .refresh)
    fail(swap, in: &queue)
    fail(link, in: &queue)
    let other = PlanWrite([put("d")])
    begin(other, in: &queue)
    queue.finish(other)
    #expect(queue.failed == [swap, link])
    begin(swap, in: &queue)
    #expect(queue.failed == [link])
    queue.finish(swap)
    #expect(queue.failed == [link])
    queue.dismissFailed()
    #expect(queue.failed.isEmpty)
}

@Test func aNewerEditOfOneRunReplacesTheFailedUnit() {
    var queue = PlanWriteQueue()
    fail(PlanWrite([put("a"), put("b", "2026-12-23")]), in: &queue)
    fail(PlanWrite([put("b", "2026-12-24")]), in: &queue)
    #expect(queue.failed == [PlanWrite([put("b", "2026-12-24")])])
}

@Test func aSecondWriteOfARunWaits() {
    var queue = PlanWriteQueue()
    let empty = queue.start(PlanWrite([]))
    begin(PlanWrite([put("a", "2026-12-24")]), in: &queue)
    let second = queue.start(PlanWrite([.delete(id: "a", baseRevision: 1), put("b")]))
    #expect(!empty && !second)
    #expect(queue.runIds == ["a"])
    #expect(queue.isWriting(on: "2026-12-24") && !queue.isWriting(on: "2026-12-22"))
}

@Test func aReadDuringAWriteAsksForANewRead() {
    var queue = PlanWriteQueue()
    let first = PlanWrite([put("a")])
    let second = PlanWrite([put("b")])
    begin(first, in: &queue)
    queue.recordRead()
    begin(second, in: &queue)
    let sawRead = (first: queue.finish(first), second: queue.finish(second))
    #expect(sawRead == (true, false))
}

@Test func aNewSessionKeepsTheFailedWritesOfItsAccountOnly() {
    var queue = PlanWriteQueue()
    let failed = PlanWrite([put("a")])
    let waiting = PlanWrite([put("b")])
    fail(failed, in: &queue)
    begin(waiting, in: &queue)
    var other = queue
    queue.beginSession(sameAccount: true)
    #expect(queue.failed == [failed, waiting] && queue.runIds.isEmpty)
    other.beginSession(sameAccount: false)
    #expect(other == PlanWriteQueue())
}

@Test func onePickHasOneRunId() {
    let sheet = UUID()
    let pick = PlanPick(sheet: sheet, date: "2026-12-22", source: source)
    // Another workout from the same sheet takes the place of the first one.
    #expect(pick.runId == PlanPick(sheet: sheet, date: "2026-12-22", source: .template(templateId: "long", values: ["km": 18])).runId)
    let others = [PlanPick(sheet: UUID(), date: "2026-12-22", source: source), PlanPick(sheet: sheet, date: "2026-12-23", source: source)]
    #expect(Set((others + [pick]).map(\.runId)).count == 3)
}

@Test func onlyAFailedNewRunIsUnconfirmed() {
    let new = PlanWrite([.put(id: "new", ScheduledRunWrite(date: "2026-12-22", source: source))])
    let edit = PlanWrite([.put(id: "old", ScheduledRunWrite(date: "2026-12-22", source: source, baseRevision: 2))])
    var queue = PlanWriteQueue()
    fail(edit, in: &queue)
    begin(new, in: &queue)
    #expect(queue.unconfirmedRun(on: "2026-12-22") == nil)
    _ = queue.finish(new, keepsForRetry: true)
    #expect(queue.unconfirmedRun(on: "2026-12-22") == "new" && queue.unconfirmedRun(on: "2026-12-23") == nil)
}

@Test func theEditRulesNeedAGoodReadAndAConnection() {
    #expect(PlanEditRules.canEdit(isDemo: true, isLoaded: false, isConnected: false))
    #expect(PlanEditRules.canEdit(isDemo: false, isLoaded: true, isConnected: true))
    #expect(!PlanEditRules.canEdit(isDemo: false, isLoaded: true, isConnected: false))
    #expect(!PlanEditRules.canEdit(isDemo: false, isLoaded: false, isConnected: true))
}

@Test func anOvertakenReadRepeatsWithALimit() {
    func repeats(_ reads: Int, overtaken: Bool = true, hasWeek: Bool = true, needsNewRuns: Bool = true) -> Bool {
        PlanEditRules.readsAgain(afterReads: reads, overtaken: overtaken, hasShownWeek: hasWeek, needsNewRuns: needsNewRuns)
    }
    #expect(repeats(1) && repeats(1, hasWeek: false, needsNewRuns: false))
    #expect(!repeats(1, overtaken: false) && !repeats(1, needsNewRuns: false))
    #expect(!repeats(PlanEditRules.maximumReads))
}

@Test func onlyAWriteForOneDayEndsWithItsDay() {
    var queue = PlanWriteQueue()
    let suggestion = PlanWrite([put("a")], onlyOn: "2026-12-22")
    let own = PlanWrite([put("b")])
    fail(suggestion, in: &queue)
    fail(own, in: &queue)
    let sameDay = queue.dropFailed(before: "2026-12-22")
    #expect(!sameDay && queue.failed == [suggestion, own])
    let nextDay = queue.dropFailed(before: "2026-12-23")
    #expect(nextDay && queue.failed == [own])
}
