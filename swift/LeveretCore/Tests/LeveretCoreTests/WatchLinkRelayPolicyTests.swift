import Foundation
import LeveretCore
import Testing

private let now: Int64 = 1_800_000_000_000
private let sha = String(repeating: "c", count: 64)
private let entry = UploadQueueEntry(runId: "run-1", sha256: sha, sequence: 1, byteCount: 10)

private func candidate(queuedAgoMs: Int64? = 0, direct: DirectUploadState = .waiting) -> RelayCandidate {
    RelayCandidate(entry: entry, queuedAtMs: queuedAgoMs.map { now - $0 }, direct: direct)
}

private func offers(_ candidate: RelayCandidate, paired: Bool = true, counterpart: Bool = true, ledger: RelayLedger = RelayLedger()) -> Bool {
    WatchRelayPolicy.shouldOffer(candidate, isPaired: paired, hasCounterpart: counterpart, ledger: ledger, nowMs: now)
}

@Test func aRetryableFailureGivesAnOfferAtOnce() {
    #expect(offers(candidate(queuedAgoMs: 1_000, direct: .retryableFailure)))
}

@Test func aRecordingIsOfferedAfter30SecondsInTheQueue() {
    #expect(!offers(candidate(queuedAgoMs: 29_999)))
    #expect(offers(candidate(queuedAgoMs: 30_000)))
    #expect(!offers(candidate(queuedAgoMs: nil)))
}

@Test func aRefusedRecordingOrAnUnpairedWatchNeverOffers() {
    #expect(!offers(candidate(queuedAgoMs: 60_000, direct: .refused)))
    #expect(!offers(candidate(queuedAgoMs: 60_000), paired: false))
    #expect(!offers(candidate(queuedAgoMs: 60_000), counterpart: false))
}

@Test func aRecordingIsOfferedOneTimePerHash() {
    var ledger = RelayLedger()
    ledger.recordOffer(runId: "run-1", sha256: sha, nowMs: now - 60_000)
    #expect(!offers(candidate(queuedAgoMs: 120_000, direct: .retryableFailure), ledger: ledger))

    var otherHash = RelayLedger()
    otherHash.recordOffer(runId: "run-1", sha256: String(repeating: "d", count: 64), nowMs: now - 60_000)
    #expect(offers(candidate(queuedAgoMs: 120_000), ledger: otherHash))
}

@Test func anOfferWithoutReceiptCanGoAgainAfter6Hours() {
    var ledger = RelayLedger()
    ledger.recordOffer(runId: "run-1", sha256: sha, nowMs: now - WatchRelayPolicy.reofferAfterMs)
    #expect(offers(candidate(queuedAgoMs: 7 * 3_600_000), ledger: ledger))
}

@Test func theLedgerKeepsOneOfferPerRunAndForgetsRunsThatLeftTheQueue() throws {
    var ledger = RelayLedger()
    ledger.recordOffer(runId: "run-1", sha256: sha, nowMs: 1)
    ledger.recordOffer(runId: "run-1", sha256: sha, nowMs: 2)
    ledger.recordOffer(runId: "run-2", sha256: sha, nowMs: 3)
    #expect(ledger.entries.count == 2)
    ledger.prune(keeping: ["run-2"])
    #expect(ledger.entries.map(\.runId) == ["run-2"])

    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("relay-ledger-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    #expect(RelayLedger.load(from: folder) == RelayLedger())
    #expect(ledger.save(to: folder))
    #expect(RelayLedger.load(from: folder) == ledger)
}

@Test func aDirectReceiptCancelsTheTransferOfThatRun() {
    #expect(WatchRelayPolicy.transfersToCancel(active: ["run-1", "run-2"], queued: ["run-2"]) == ["run-1"])
    #expect(WatchRelayPolicy.transfersToCancel(active: [], queued: ["run-2"]).isEmpty)
}

@Test func progressNotesGoAtMostEvery2Seconds() {
    #expect(WatchRelayPolicy.isProgressDue(lastNoteMs: nil, nowMs: now))
    #expect(!WatchRelayPolicy.isProgressDue(lastNoteMs: now - 1_999, nowMs: now))
    #expect(WatchRelayPolicy.isProgressDue(lastNoteMs: now - 2_000, nowMs: now))
}

@Test func theOffersComeInQueueOrder() {
    let late = RelayCandidate(entry: UploadQueueEntry(runId: "b", sha256: sha, sequence: 2, byteCount: 1), queuedAtMs: 0, direct: .waiting)
    let early = RelayCandidate(entry: UploadQueueEntry(runId: "a", sha256: sha, sequence: 1, byteCount: 1), queuedAtMs: 0, direct: .waiting)
    let result = WatchRelayPolicy.offers([late, early], isPaired: true, hasCounterpart: true, ledger: RelayLedger(), nowMs: now)
    #expect(result.map(\.runId) == ["a", "b"])
}

@Test func theQueueGivesTheTimeOfARecording() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("relay-queue-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let queue = try UploadQueue(directory: folder)
    let data = Data("recording".utf8)
    let queued = try queue.enqueue(runId: "run-9", sha256: SHA256.hex(data), recording: data)
    let time = try #require(queue.queuedAtMs(of: queued))
    #expect(abs(Double(time) - Date().timeIntervalSince1970 * 1000) < 60_000)
}
