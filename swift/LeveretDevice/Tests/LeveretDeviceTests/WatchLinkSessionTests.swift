import Foundation
import LeveretCore
import LeveretDevice
import Testing

/// Counts the uploads and answers with a receipt for the same bytes.
private final class FakeUploader: @unchecked Sendable {
    private let lock = NSLock()
    private var calls: [(runId: String, sha256: String)] = []

    var count: Int { lock.withLock { calls.count } }

    func upload(runId: String, sha256: String, data: Data) -> RelayUploadResult {
        lock.withLock { calls.append((runId, sha256)) }
        guard SHA256.hex(data) == sha256 else { return .rejected(message: "Hash") }
        return .stored(runId: runId, sha256: sha256)
    }
}

/// Fails the first upload with a retryable error, then passes each upload to `inner`.
private final class FailOnceUploader: @unchecked Sendable {
    private let lock = NSLock()
    private var failed = false
    private let inner: FakeUploader

    init(_ inner: FakeUploader) {
        self.inner = inner
    }

    func upload(runId: String, sha256: String, data: Data) -> RelayUploadResult {
        let fail = lock.withLock { () -> Bool in
            defer { failed = true }
            return !failed
        }
        if fail { return .retryableFailure("offline") }
        return inner.upload(runId: runId, sha256: sha256, data: data)
    }
}

private struct Fixture {
    let root: URL
    let pair: FakeWatchLinkPair
    let watchQueue: UploadQueue
    let phoneRoot: URL
    let watch: WatchRelayEngine
    let phone: PhoneRelayEngine
    let uploader: FakeUploader
    let entry: UploadQueueEntry

    var phoneQueue: UploadQueue {
        get throws { try UploadQueue.forOwner("u1", root: phoneRoot) }
    }
}

private let startMs: Int64 = 1_800_000_000_000

private func recording(runId: String) throws -> Data {
    let header = RecordingHeader(
        runId: runId, preparedRunId: "prep-1", family: .easy, powerSource: .watch, device: "Watch",
        startedAt: startMs, columns: ["elapsedSec", "distanceM"], stepEvents: []
    )
    let samples = RecordingSampleColumns(
        elapsedSec: [0, 1, 2], powerW: [nil, nil, nil], heartRateBpm: [nil, nil, nil], speedMps: [nil, nil, nil],
        cadenceSpm: [nil, nil, nil], altitudeM: [nil, nil, nil], distanceM: [0, 3, 6], lat: [nil, nil, nil], lon: [nil, nil, nil]
    )
    return try RecordingCodec.encode(WatchRecording(header: header, samples: samples))
}

@MainActor
private func fixture(phoneUser: String? = "u1", watchOwner: String = "u1") throws -> Fixture {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("watchlink-test-\(UUID().uuidString)")
    let pair = FakeWatchLinkPair(inbox: root.appendingPathComponent("inbox"))
    pair.phone.activate()
    pair.watch.activate()
    _ = pair.phone.drain()
    _ = pair.watch.drain()

    let watchQueue = try UploadQueue.forOwner(watchOwner, root: root.appendingPathComponent("watch-queues"))
    let data = try recording(runId: "run-1")
    let entry = try watchQueue.enqueue(runId: "run-1", sha256: SHA256.hex(data), recording: data)

    var clock = startMs + 60_000
    let watch = WatchRelayEngine(
        session: pair.watch, relayFolder: root.appendingPathComponent("relay"), deviceLabel: "Watch Ultra",
        now: { clock += 1; return clock }
    )
    watch.titles = ["prep-1": "Easy 45"]
    watch.setOwner(watchOwner, queue: watchQueue)

    let uploader = FakeUploader()
    let phone = PhoneRelayEngine(session: pair.phone)
    let phoneRoot = root.appendingPathComponent("relay-queues")
    phone.configure(isLive: true, userId: phoneUser, queueRoot: phoneRoot) { runId, sha256, data in
        uploader.upload(runId: runId, sha256: sha256, data: data)
    }
    return Fixture(
        root: root, pair: pair, watchQueue: watchQueue, phoneRoot: phoneRoot, watch: watch, phone: phone, uploader: uploader,
        entry: entry
    )
}

/// Routes the events of each side to its engine until no side has an event left.
@MainActor
private func pump(_ fixture: Fixture) async {
    var busy = true
    while busy {
        busy = false
        for event in fixture.pair.phone.drain() {
            busy = true
            switch event {
            case let .file(url, metadata): await fixture.phone.handleFile(at: url, metadata: metadata)
            default: break
            }
        }
        for event in fixture.pair.watch.drain() {
            busy = true
            switch event {
            case let .queued(data):
                if case let .relayReceipt(receipt) = WatchLinkEnvelope.decode(data) { fixture.watch.handleReceipt(receipt) }
            case let .transferFinished(runId, error): fixture.watch.transferFinished(runId: runId, error: error)
            case let .transferProgress(runId, fraction): await fixture.watch.transferProgress(runId: runId, fraction: fraction)
            default: break
            }
        }
    }
}

@MainActor
@Test func aRelayEndsWithOneUploadAndTwoEmptyQueues() async throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    var phases: [RecordingRelayProgress.Phase] = []
    var offers: [RecordingRelayOffer] = []
    fixture.phone.phaseChanged = { _, phase in phases.append(phase) }
    fixture.phone.offerReceived = { offers.append($0) }

    let offered = fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true)
    #expect(offered == ["run-1"])
    await pump(fixture)

    #expect(fixture.uploader.count == 1)
    #expect(try fixture.watchQueue.pending().isEmpty)
    #expect(try fixture.phoneQueue.pending().isEmpty)
    #expect(phases == [.uploading, .stored])
    #expect(offers.first?.title == "Easy 45")
    #expect(offers.first?.distanceM == 6)
    #expect(offers.first?.durationSec == 2)
    #expect(fixture.watch.activeTransfers.isEmpty)
}

@MainActor
@Test func aDroppedReceiptIsReplayedAndRemovesNothingTwice() async throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    fixture.pair.phone.holdsDelivery = true

    fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true)
    await pump(fixture)
    #expect(fixture.uploader.count == 1)
    #expect(try fixture.phoneQueue.pending().isEmpty)
    #expect(try fixture.watchQueue.pending().count == 1)

    fixture.pair.phone.holdsDelivery = false
    fixture.pair.phone.release()
    fixture.pair.phone.replayQueued(at: 0)
    await pump(fixture)
    #expect(try fixture.watchQueue.pending().isEmpty)
    #expect(fixture.uploader.count == 1)
}

@MainActor
@Test func aRecordingOfAnotherAccountGetsAccountMismatchAndNoUpload() async throws {
    let fixture = try fixture(phoneUser: "u2", watchOwner: "u1")
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    var receipts: [RecordingRelayReceipt] = []
    fixture.watch.receiptApplied = { receipt, _ in receipts.append(receipt) }

    fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true)
    await pump(fixture)

    #expect(fixture.uploader.count == 0)
    #expect(receipts.map(\.outcome) == [.accountMismatch])
    #expect(try fixture.watchQueue.pending().count == 1)
    #expect(try UploadQueue.forOwner("u2", root: fixture.phoneRoot).pending().isEmpty)
    let inbox = fixture.root.appendingPathComponent("inbox").appendingPathComponent("phone")
    #expect(((try? FileManager.default.contentsOfDirectory(atPath: inbox.path)) ?? []).isEmpty)
}

@MainActor
@Test func aFileThatArrivesTwiceGivesOneQueueEntryAndASafeSecondUpload() async throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true)
    let first = fixture.pair.phone.drain()
    guard case let .file(url, metadata) = first.first(where: { if case .file = $0 { true } else { false } }) else {
        Issue.record("No file arrived")
        return
    }
    let copy = url.deletingLastPathComponent().appendingPathComponent("second.lvrr")
    try FileManager.default.copyItem(at: url, to: copy)
    await fixture.phone.handleFile(at: url, metadata: metadata)
    await fixture.phone.handleFile(at: copy, metadata: metadata)
    await pump(fixture)

    #expect(fixture.uploader.count == 2)
    #expect(try fixture.phoneQueue.pending().isEmpty)
    #expect(try fixture.watchQueue.pending().isEmpty)
}

@MainActor
@Test func theWatchOffersARecordingOneTimeAndCancelsAfterADirectReceipt() async throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    fixture.pair.watch.holdsDelivery = true

    #expect(fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true) == ["run-1"])
    #expect(fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true).isEmpty)

    try fixture.watchQueue.acknowledge(runId: "run-1", sha256: fixture.entry.sha256)
    fixture.watch.offerDue(direct: [:], isPaired: true)
    #expect(fixture.pair.watch.cancelledTransfers == ["run-1"])
    fixture.pair.watch.release()
    #expect(fixture.pair.phone.drain().isEmpty)
}

@MainActor
@Test func anUnpairedWatchOffersNothing() throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    #expect(fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: false).isEmpty)
    #expect(fixture.watch.offerDue(direct: ["run-1": .refused], isPaired: true).isEmpty)
}

@MainActor
@Test func theFakeDropsALiveMessageAndRefusesAnUnreachablePeer() async throws {
    let pair = FakeWatchLinkPair()
    pair.phone.activate()
    pair.watch.activate()
    _ = pair.phone.drain()
    pair.watch.dropsLiveMessages = true
    try await pair.watch.sendLive(Data([1]))
    #expect(pair.phone.drain().isEmpty)

    pair.setReachable(false)
    await #expect(throws: WatchLinkError.notReachable) { try await pair.watch.sendLive(Data([2])) }
}

@MainActor
@Test func aRetryUploadsWhatTheRelayQueueKeptAfterAFailure() async throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    let uploader = FailOnceUploader(fixture.uploader)
    fixture.phone.configure(isLive: true, userId: "u1", queueRoot: fixture.phoneRoot) { runId, sha256, data in
        uploader.upload(runId: runId, sha256: sha256, data: data)
    }
    fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true)
    await pump(fixture)
    #expect(try fixture.phoneQueue.pending().count == 1)
    #expect(try fixture.watchQueue.pending().count == 1)

    await fixture.phone.retryPending()
    await pump(fixture)
    #expect(try fixture.phoneQueue.pending().isEmpty)
    #expect(try fixture.watchQueue.pending().isEmpty)
}

/// Holds each upload until the test releases it with a result.
private final class GatedUploader: @unchecked Sendable {
    private let lock = NSLock()
    private var calls: [String] = []
    private var waiting: [CheckedContinuation<RelayUploadResult, Never>] = []

    var runIds: [String] { lock.withLock { calls } }

    func upload(runId: String) async -> RelayUploadResult {
        await withCheckedContinuation { continuation in
            lock.withLock {
                calls.append(runId)
                waiting.append(continuation)
            }
        }
    }

    func release(_ result: RelayUploadResult) {
        let continuation = lock.withLock { waiting.isEmpty ? nil : waiting.removeFirst() }
        continuation?.resume(returning: result)
    }
}

/// Yields to other tasks until `condition` is true, for at most 10,000 turns.
@MainActor
private func waitUntil(_ condition: () -> Bool) async {
    for _ in 0..<10_000 where !condition() {
        await Task.yield()
    }
}

@MainActor
@Test func aNewAccountDuringAnUploadNeverGetsARecordingOfTheFirstAccount() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("watchlink-test-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let phoneRoot = root.appendingPathComponent("relay-queues")
    let queueA = try UploadQueue.forOwner("account-a", root: phoneRoot)
    for runId in ["a1", "a2"] {
        let data = try recording(runId: runId)
        try queueA.enqueue(runId: runId, sha256: SHA256.hex(data), recording: data)
    }
    let pair = FakeWatchLinkPair(inbox: root.appendingPathComponent("inbox"))
    pair.phone.activate()
    pair.watch.activate()
    _ = pair.phone.drain()
    _ = pair.watch.drain()

    let phone = PhoneRelayEngine(session: pair.phone)
    var phases: [String] = []
    var refreshes = 0
    var signIns = 0
    phone.phaseChanged = { runId, phase in phases.append("\(runId) \(phase)") }
    phone.refreshRequested = { refreshes += 1 }
    phone.signInRequested = { signIns += 1 }
    let uploaderA = GatedUploader()
    phone.configure(isLive: true, userId: "account-a", queueRoot: phoneRoot) { runId, _, _ in
        await uploaderA.upload(runId: runId)
    }

    let retry = Task { await phone.retryPending() }
    await waitUntil { !uploaderA.runIds.isEmpty }
    #expect(uploaderA.runIds == ["a1"])

    let uploaderB = FakeUploader()
    phone.configure(isLive: true, userId: "account-b", queueRoot: phoneRoot) { runId, sha256, data in
        uploaderB.upload(runId: runId, sha256: sha256, data: data)
    }
    phases = []
    uploaderA.release(.retryableFailure("offline"))
    await retry.value

    #expect(uploaderB.count == 0)
    #expect(uploaderA.runIds == ["a1"])
    #expect(try queueA.pending().map(\.runId) == ["a1", "a2"])
    #expect(phases.isEmpty)
    #expect(refreshes == 0)
    #expect(signIns == 0)
    #expect(pair.phone.sentQueued.isEmpty)
    #expect(phone.uploadsInFlight.isEmpty)
}

@MainActor
@Test func aStoredReceiptOfAnEarlierAccountRemovesNothing() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("watchlink-test-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let phoneRoot = root.appendingPathComponent("relay-queues")
    let queueA = try UploadQueue.forOwner("account-a", root: phoneRoot)
    let data = try recording(runId: "a1")
    try queueA.enqueue(runId: "a1", sha256: SHA256.hex(data), recording: data)
    let pair = FakeWatchLinkPair(inbox: root.appendingPathComponent("inbox"))
    pair.phone.activate()
    _ = pair.phone.drain()

    let phone = PhoneRelayEngine(session: pair.phone)
    let uploaderA = GatedUploader()
    phone.configure(isLive: true, userId: "account-a", queueRoot: phoneRoot) { runId, _, _ in
        await uploaderA.upload(runId: runId)
    }
    let retry = Task { await phone.retryPending() }
    await waitUntil { !uploaderA.runIds.isEmpty }
    phone.configure(isLive: false, userId: nil, queueRoot: nil, uploader: nil)
    uploaderA.release(.stored(runId: "a1", sha256: SHA256.hex(data)))
    await retry.value

    #expect(try queueA.pending().map(\.runId) == ["a1"])
    #expect(pair.phone.sentQueued.isEmpty)
}

@MainActor
@Test func aQueueScanKeepsTheRelayLedgerSoAFreshEngineDoesNotOfferAgain() async throws {
    let fixture = try fixture()
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    fixture.pair.watch.holdsDelivery = true
    #expect(fixture.watch.offerDue(direct: ["run-1": .retryableFailure], isPaired: true) == ["run-1"])

    #expect(try fixture.watchQueue.pending().map(\.runId) == ["run-1"])
    #expect(fixture.watchQueue.quarantinedFileNames().isEmpty)

    var clock = startMs + 61_000
    let fresh = WatchRelayEngine(
        session: fixture.pair.watch, relayFolder: fixture.root.appendingPathComponent("relay-fresh"), deviceLabel: "Watch Ultra",
        now: { clock += 1; return clock }
    )
    fresh.setOwner("u1", queue: fixture.watchQueue)
    #expect(fresh.offerDue(direct: ["run-1": .retryableFailure], isPaired: true).isEmpty)
    #expect(fixture.watchQueue.quarantinedFileNames().isEmpty)
}

@MainActor
@Test func aCancelledQueuedMessageDoesNotArrive() {
    let pair = FakeWatchLinkPair()
    pair.phone.holdsDelivery = true
    pair.phone.sendQueued(Data([1]))
    pair.phone.sendQueued(Data([2]))
    pair.phone.cancelQueued { $0 == Data([1]) }
    pair.phone.release()
    let arrived = pair.watch.drain().compactMap { if case let .queued(data) = $0 { data } else { nil } }
    #expect(arrived == [Data([2])])
}
