import Foundation
import LeveretCore
import Testing

private let now = Date(timeIntervalSince1970: 1_766_412_000)
private let stale = now.addingTimeInterval(120)

private func relay(
    _ phase: RecordingRelayProgress.Phase,
    runId: String = "run-1",
    transferFraction: Double = 0.5,
    lastFraction: Double = 0
) -> RecordingRelayProgress {
    RecordingRelayProgress(
        runId: runId,
        title: "5 x 4 min threshold",
        deviceLabel: "Watch Ultra",
        distanceM: 10_420,
        durationSec: 2_880,
        phase: phase,
        transferFraction: transferFraction,
        lastFraction: lastFraction
    )
}

private func current(runId: String = "run-1", phase: RecordingRelayProgress.Phase = .transferring, fraction: Double = 0.4) -> SyncActivityPlan.Current {
    SyncActivityPlan.Current(runId: runId, content: SyncActivityPlan.Content(phase: phase, fraction: fraction))
}

private func next(
    current: SyncActivityPlan.Current?,
    relay: RecordingRelayProgress?,
    isForeground: Bool = true,
    activitiesEnabled: Bool = true
) -> [SyncActivityPlan.Step] {
    SyncActivityPlan.next(current: current, relay: relay, isForeground: isForeground, activitiesEnabled: activitiesEnabled, now: now)
}

@Test(arguments: [RecordingRelayProgress.Phase.transferring, .uploading])
func anActiveRelayInTheForegroundStartsAnActivity(phase: RecordingRelayProgress.Phase) {
    let progress = relay(phase)
    #expect(next(current: nil, relay: progress) == [
        .start(progress, SyncActivityPlan.Content(phase: phase, fraction: progress.fraction), staleDate: stale),
    ])
}

@Test func anActiveRelayInTheBackgroundStartsNothing() {
    #expect(next(current: nil, relay: relay(.transferring), isForeground: false).isEmpty)
}

@Test func anActiveRelayWithActivitiesTurnedOffStartsNothing() {
    #expect(next(current: nil, relay: relay(.transferring), activitiesEnabled: false).isEmpty)
}

@Test(arguments: [RecordingRelayProgress.Phase.stored, .failed])
func aFinishedRelayWithoutAnActivityStartsNothing(phase: RecordingRelayProgress.Phase) {
    #expect(next(current: nil, relay: relay(phase)).isEmpty)
}

@Test func aNewWholePercentUpdatesTheActivity() {
    let progress = relay(.transferring, transferFraction: 0.5)
    #expect(next(current: current(fraction: 0.39), relay: progress) == [
        .update(SyncActivityPlan.Content(phase: .transferring, fraction: 0.4), staleDate: stale),
    ])
}

@Test func aChangeUnderOneWholePercentGivesNoUpdate() {
    let progress = relay(.transferring, transferFraction: 0.5062)
    #expect(progress.fraction > 0.4)
    #expect(next(current: current(fraction: 0.4), relay: progress).isEmpty)
}

@Test func aNewPhaseUpdatesTheActivity() {
    #expect(next(current: current(fraction: 0.8), relay: relay(.uploading)) == [
        .update(SyncActivityPlan.Content(phase: .uploading, fraction: 0.9), staleDate: stale),
    ])
}

@Test func anUpdateWorksInTheBackground() {
    #expect(next(current: current(fraction: 0.1), relay: relay(.transferring), isForeground: false).count == 1)
}

@Test func anActivityOfAnotherRunEndsThenANewOneStarts() {
    let progress = relay(.transferring, runId: "run-2")
    #expect(next(current: current(runId: "run-1", fraction: 0.4), relay: progress) == [
        .end(SyncActivityPlan.Content(phase: .transferring, fraction: 0.4), dismissal: .immediate),
        .start(progress, SyncActivityPlan.Content(phase: .transferring, fraction: 0.4), staleDate: stale),
    ])
}

@Test func anActivityOfAnotherRunInTheBackgroundOnlyEnds() {
    #expect(next(current: current(runId: "run-1"), relay: relay(.transferring, runId: "run-2"), isForeground: false) == [
        .end(SyncActivityPlan.Content(phase: .transferring, fraction: 0.4), dismissal: .immediate),
    ])
}

@Test func aStoredRelayEndsAtOneHundredPercentAfterEightSeconds() {
    #expect(next(current: current(fraction: 0.9), relay: relay(.stored), isForeground: false) == [
        .end(SyncActivityPlan.Content(phase: .stored, fraction: 1), dismissal: .at(now.addingTimeInterval(8))),
    ])
}

@Test func aFailedRelayEndsWithTheLastPercentAfterFiveMinutes() {
    let progress = relay(.transferring, transferFraction: 0.55).moved(to: .failed)
    #expect(SyncActivityPlan.wholePercent(progress.fraction) == 44)
    #expect(next(current: current(fraction: 0.44), relay: progress) == [
        .end(SyncActivityPlan.Content(phase: .failed, fraction: progress.fraction), dismissal: .at(now.addingTimeInterval(300))),
    ])
}

@Test func noRelayEndsTheActivityAtOnce() {
    #expect(next(current: current(fraction: 0.6), relay: nil) == [
        .end(SyncActivityPlan.Content(phase: .transferring, fraction: 0.6), dismissal: .immediate),
    ])
}

@Test func noRelayAndNoActivityDoesNothing() {
    #expect(next(current: nil, relay: nil).isEmpty)
}

@Test(arguments: [(0.0, 0), (0.29, 29), (0.719, 71), (0.72, 72), (1.0, 100), (1.4, 100), (-0.2, 0), (Double.nan, 0)])
func theWholePercentRoundsDown(fraction: Double, percent: Int) {
    #expect(SyncActivityPlan.wholePercent(fraction) == percent)
}
