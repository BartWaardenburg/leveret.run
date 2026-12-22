import Foundation
import LeveretCore
import Testing

private let sha = String(repeating: "e", count: 64)
private let offer = RecordingRelayOffer(
    runId: "run-1", sha256: sha, byteCount: 100, ownerId: "u1", title: "Easy", distanceM: 8000, durationSec: 2700,
    startedAtMs: 1, deviceLabel: "Watch"
)
private let live = PhoneRelayContext(isLive: true, userId: "u1")

private func receipt(_ outcome: RecordingRelayReceipt.Outcome) -> PhoneRelayAction {
    .sendReceipt(RecordingRelayReceipt(runId: "run-1", sha256: sha, outcome: outcome))
}

@Test func aFileOfTheAccountGoesIntoTheRelayQueue() {
    #expect(PhoneRelayReducer.reduce(.fileReceived(offer), context: live) == [.enqueue])
}

@Test func aFileOfAnotherAccountGetsAccountMismatchAndNoUpload() {
    let other = PhoneRelayContext(isLive: true, userId: "u2")
    #expect(PhoneRelayReducer.reduce(.fileReceived(offer), context: other) == [receipt(.accountMismatch), .deleteFile])
    let demo = PhoneRelayContext(isLive: false, userId: "u1")
    #expect(PhoneRelayReducer.reduce(.fileReceived(offer), context: demo) == [receipt(.accountMismatch), .deleteFile])
    let unknown = PhoneRelayContext(isLive: true, userId: nil)
    #expect(PhoneRelayReducer.reduce(.fileReceived(offer), context: unknown) == [receipt(.accountMismatch), .deleteFile])
}

@Test func aQueuedFileStartsTheUpload() {
    #expect(PhoneRelayReducer.reduce(.enqueueFinished(offer, .queued), context: live) == [
        .deleteFile, .setPhase(runId: "run-1", phase: .uploading), .startUpload(runId: "run-1", sha256: sha),
    ])
}

@Test func aFileThatArrivesTwiceStartsOneUpload() {
    let busy = PhoneRelayContext(isLive: true, userId: "u1", uploadsInFlight: ["run-1"])
    #expect(PhoneRelayReducer.reduce(.fileReceived(offer), context: busy) == [.enqueue])
    #expect(PhoneRelayReducer.reduce(.enqueueFinished(offer, .queued), context: busy) == [.deleteFile])
}

@Test func aHashMismatchGetsItsReceipt() {
    #expect(PhoneRelayReducer.reduce(.enqueueFinished(offer, .hashMismatch), context: live) == [
        .deleteFile, receipt(.hashMismatch), .setPhase(runId: "run-1", phase: .failed),
    ])
    #expect(PhoneRelayReducer.reduce(.enqueueFinished(offer, .failed("disk")), context: live) == [
        .deleteFile, .setPhase(runId: "run-1", phase: .failed),
    ])
}

@Test func aStoredUploadAcknowledgesTheEntryWithTheReceipt() {
    let event = PhoneRelayEvent.uploadFinished(runId: "run-1", sha256: sha, result: .stored(runId: "run-1", sha256: sha))
    #expect(PhoneRelayReducer.reduce(event, context: live) == [
        .acknowledge(runId: "run-1", sha256: sha, receiptRunId: "run-1", receiptSha256: sha),
    ])
    #expect(PhoneRelayReducer.reduce(.acknowledged(runId: "run-1", sha256: sha, matched: true), context: live) == [
        receipt(.stored), .setPhase(runId: "run-1", phase: .stored), .refresh,
    ])
}

@Test func aReceiptForOtherBytesKeepsTheEntryAndSendsNoReceipt() {
    #expect(PhoneRelayReducer.reduce(.acknowledged(runId: "run-1", sha256: sha, matched: false), context: live) == [
        .setPhase(runId: "run-1", phase: .failed),
    ])
}

@Test func aConflictOrARejectionRemovesTheEntry() {
    #expect(PhoneRelayReducer.reduce(.uploadFinished(runId: "run-1", sha256: sha, result: .conflict), context: live) == [
        receipt(.conflict), .removeEntry(runId: "run-1", sha256: sha), .setPhase(runId: "run-1", phase: .failed),
    ])
    #expect(PhoneRelayReducer.reduce(.uploadFinished(runId: "run-1", sha256: sha, result: .rejected(message: "Bad")), context: live) == [
        receipt(.rejected(message: "Bad")), .removeEntry(runId: "run-1", sha256: sha), .setPhase(runId: "run-1", phase: .failed),
    ])
}

@Test func aRetryableErrorKeepsTheEntryWithoutAReceipt() {
    #expect(PhoneRelayReducer.reduce(.uploadFinished(runId: "run-1", sha256: sha, result: .retryableFailure("offline")), context: live) == [
        .setPhase(runId: "run-1", phase: .failed),
    ])
}

@Test func anExpiredSessionKeepsTheEntryAndOpensTheSignIn() {
    #expect(PhoneRelayReducer.reduce(.uploadFinished(runId: "run-1", sha256: sha, result: .unauthorized), context: live) == [
        .setPhase(runId: "run-1", phase: .failed), .openSignIn,
    ])
}
