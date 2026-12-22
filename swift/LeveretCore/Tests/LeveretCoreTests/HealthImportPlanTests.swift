import Foundation
import LeveretCore
import Testing

// MARK: RunDuplicate, the cases of packages/ingest/test/ingest.test.ts

private let base: Int64 = 1_700_000_000_000

private func window(_ sourceId: String, _ startOffsetMs: Int64, _ durationSec: Double) -> RunTimeWindow {
    RunTimeWindow(sourceId: sourceId, startedAtMs: base + startOffsetMs, durationSec: durationSec)
}

@Test func runsWithin60SecondsThatOverlapAreDuplicates() {
    #expect(RunDuplicate.isDuplicate(window("fit:1", 0, 1800), window("hk:2", 45_000, 1790)))
}

@Test func runsMoreThan60SecondsApartAreNotDuplicates() {
    #expect(!RunDuplicate.isDuplicate(window("fit:1", 0, 1800), window("hk:2", 61_000, 1800)))
}

@Test func runsWithin60SecondsWithoutOverlapAreNotDuplicates() {
    #expect(!RunDuplicate.isDuplicate(window("fit:1", 0, 30), window("fit:2", 45_000, 30)))
}

@Test func anEqualSourceIdIsADuplicateAtAnyStart() {
    #expect(RunDuplicate.isDuplicate(window("fit:same", 0, 600), window("fit:same", 120_000, 600)))
}

@Test func anEmptySourceIdNeverMatchesByItself() {
    #expect(!RunDuplicate.isDuplicate(window("", 0, 600), window("", 120_000, 600)))
}

@Test func twoRunsWithoutADurationAndCloseStartsAreDuplicates() {
    #expect(RunDuplicate.isDuplicate(window("a", 0, 0), window("b", 59_000, 0)))
    #expect(RunDuplicate.isDuplicate(window("a", 0, -5), window("b", 60_000, 0)))
    #expect(!RunDuplicate.isDuplicate(window("a", 0, 0), window("b", 60_001, 0)))
}

@Test func theRuleIsSymmetricAndHasNoDistanceTerm() {
    let a = window("fit:1", 0, 1800)
    let b = window("hk:2", -30_000, 100)
    #expect(RunDuplicate.isDuplicate(a, b) == RunDuplicate.isDuplicate(b, a))
    #expect(RunDuplicate.isDuplicate(a, b))
}

// MARK: HealthImportPlan

private func source(_ uuid: String, bundle: String, startOffsetMs: Int64, durationSec: Double) -> HealthSourceRun {
    HealthSourceRun(
        uuid: uuid, sourceBundleId: bundle, sourceName: "App", startedAtMs: base + startOffsetMs, durationSec: durationSec,
        distanceM: 8000
    )
}

private let known = [
    KnownRun(runId: "run-1", window: RunTimeWindow(sourceId: "fit:abc", startedAtMs: base, durationSec: 2700)),
]

@Test func theSourceIdHasTheHealthKitForm() {
    #expect(source("U-1", bundle: "com.stryd", startOffsetMs: 0, durationSec: 1).sourceId == "healthkit:com.stryd:U-1")
}

@Test func aWorkoutOfTheLeveretWatchIsAnOwnRecording() {
    let run = source("U-1", bundle: "run.leveret.app.watch", startOffsetMs: 0, durationSec: 2700)
    #expect(HealthImportPlan.classify(run, known: known) == .ownRecording)
}

@Test func aWorkoutAtTheTimeOfAKnownRunIsADuplicate() {
    let run = source("U-2", bundle: "com.stryd", startOffsetMs: 20_000, durationSec: 2600)
    #expect(HealthImportPlan.classify(run, known: known) == .duplicate(runId: "run-1"))
}

@Test func aWorkoutAtAnotherTimeIsNew() {
    let run = source("U-3", bundle: "com.stryd", startOffsetMs: 3_600_000, durationSec: 2600)
    #expect(HealthImportPlan.classify(run, known: known) == .new)
}

@Test func aWorkoutWithoutADurationMatchesOnlyAnotherRunWithoutADuration() {
    let run = source("U-4", bundle: "com.stryd", startOffsetMs: 10_000, durationSec: 0)
    #expect(HealthImportPlan.classify(run, known: known) == .new)
    let zeroKnown = [KnownRun(runId: "run-0", window: RunTimeWindow(sourceId: "fit:z", startedAtMs: base, durationSec: 0))]
    #expect(HealthImportPlan.classify(run, known: zeroKnown) == .duplicate(runId: "run-0"))
}

@Test func theLedgerListsOnlyTheNewRuns() {
    let runs = [
        source("U-1", bundle: "run.leveret.app.watch", startOffsetMs: 0, durationSec: 2700),
        source("U-2", bundle: "com.stryd", startOffsetMs: 20_000, durationSec: 2600),
        source("U-3", bundle: "com.stryd", startOffsetMs: 3_600_000, durationSec: 2600),
    ]
    let ledger = HealthLedger(queriedAtMs: base, runs: HealthImportPlan.classify(runs, known: known))
    #expect(ledger.newRuns.map(\.uuid) == ["U-3"])
    let data = try? JSONEncoder().encode(ledger)
    #expect(data.flatMap { try? JSONDecoder().decode(HealthLedger.self, from: $0) } == ledger)
}

@Test func theAccessStateFollowsTheFactsOfAppleHealth() {
    #expect(HealthImportPlan.accessState(isAvailable: false, wouldShowSheet: true, workoutCount: nil) == .unavailable)
    #expect(HealthImportPlan.accessState(isAvailable: true, wouldShowSheet: true, workoutCount: nil) == .notAsked)
    #expect(HealthImportPlan.accessState(isAvailable: true, wouldShowSheet: false, workoutCount: nil) == .connected)
    #expect(HealthImportPlan.accessState(isAvailable: true, wouldShowSheet: false, workoutCount: 0) == .noAccess)
    #expect(HealthImportPlan.accessState(isAvailable: true, wouldShowSheet: false, workoutCount: 3) == .connected)
}

@Test func aQueryAtActivationRunsAtMostEvery15Minutes() {
    #expect(HealthImportPlan.isQueryDue(lastQueryMs: nil, nowMs: base))
    #expect(!HealthImportPlan.isQueryDue(lastQueryMs: base, nowMs: base + 14 * 60_000))
    #expect(HealthImportPlan.isQueryDue(lastQueryMs: base, nowMs: base + 15 * 60_000))
    #expect(HealthImportPlan.isQueryDue(lastQueryMs: base, nowMs: base - 1))
}
