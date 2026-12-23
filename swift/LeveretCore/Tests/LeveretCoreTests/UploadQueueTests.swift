import Foundation
import LeveretCore
import Testing

/// A new empty directory under the temporary directory of the test process.
private func makeDirectory() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("upload-queue-\(UUID().uuidString)", isDirectory: true)
}

private let recordingA = Data("recording A".utf8)
private let recordingB = Data("recording B".utf8)

@Test func enqueueWritesTheRecordingAndTheEntryFile() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)

    let entry = try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    #expect(entry.sequence == 1)
    #expect(entry.byteCount == recordingA.count)

    let files = try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted()
    #expect(files == ["run-a.json", "run-a.lvrr"])
    #expect(try queue.recording(runId: "run-a") == recordingA)
}

@Test func aNewQueueReloadsPendingEntriesInOrder() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let first = UploadQueue(directory: directory)
    try first.enqueue(runId: "run-b", sha256: SHA256.hex(recordingB), recording: recordingB)
    try first.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)

    let reopened = UploadQueue(directory: directory)
    let pending = try reopened.pending()
    #expect(pending.map(\.runId) == ["run-b", "run-a"])
    #expect(pending.map(\.sequence) == [1, 2])
    #expect(try reopened.recording(runId: "run-a") == recordingA)
}

@Test func anEntryWithoutItsRecordingGoesToQuarantineAndAnOrphanRecordingIsRecovered() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    try FileManager.default.removeItem(at: directory.appendingPathComponent("run-a.lvrr"))
    // A recording file without an entry file is the state after a crash between the two writes.
    try recordingB.write(to: directory.appendingPathComponent("run-b.lvrr"))

    let pending = try queue.pending()
    #expect(pending == [UploadQueueEntry(runId: "run-b", sha256: SHA256.hex(recordingB), sequence: 1, byteCount: recordingB.count)])
    #expect(try queue.recording(runId: "run-b") == recordingB)
    #expect(queue.quarantinedFileNames() == ["run-a.json"])
    #expect(throws: UploadQueueError.notFound("run-a")) { try queue.recording(runId: "run-a") }
}

@Test func aCorruptEntryGoesToQuarantineAndDoesNotHideOrBlockOtherRuns() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    try recordingB.write(to: directory.appendingPathComponent("run-bad.lvrr"))
    try Data("{not json".utf8).write(to: directory.appendingPathComponent("run-bad.json"))

    #expect(try queue.pending().map(\.runId) == ["run-a"])
    #expect(queue.quarantinedFileNames() == ["run-bad.json", "run-bad.lvrr"])

    let next = try queue.enqueue(runId: "run-c", sha256: SHA256.hex(recordingB), recording: recordingB)
    #expect(next.sequence == 2)
    #expect(try queue.pending().map(\.runId) == ["run-a", "run-c"])
}

@Test func aCorruptEntryForTheSameRunIsReplacedOnEnqueue() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    try recordingA.write(to: directory.appendingPathComponent("run-a.lvrr"))
    try Data("[]".utf8).write(to: directory.appendingPathComponent("run-a.json"))

    let entry = try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    #expect(entry.sequence == 1)
    #expect(try queue.recording(runId: "run-a") == recordingA)
    #expect(queue.quarantinedFileNames() == ["run-a.json", "run-a.lvrr"])
}

@Test func eachOwnerHasAnIsolatedQueue() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let accountA = try UploadQueue.forOwner("user-a", root: root)
    try accountA.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)

    let accountB = try UploadQueue.forOwner("user-b", root: root)
    #expect(accountB.directory != accountA.directory)
    #expect(try accountB.pending().isEmpty)
    #expect(throws: UploadQueueError.notFound("run-a")) { try accountB.recording(runId: "run-a") }

    // A new pairing with account A finds its recordings again.
    let accountAAgain = try UploadQueue.forOwner("user-a", root: root)
    #expect(try accountAAgain.pending().map(\.runId) == ["run-a"])
    #expect(throws: UploadQueueError.invalidOwner) { try UploadQueue.forOwner("", root: root) }
}

@Test func aReceiptForAnotherRunOrHashKeepsTheEntry() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    let sha = SHA256.hex(recordingA)
    let entry = try queue.enqueue(runId: "run-a", sha256: sha, recording: recordingA)

    #expect(try !queue.acknowledge(entry, receiptRunId: "run-other", receiptSha256: sha))
    #expect(try !queue.acknowledge(entry, receiptRunId: "run-a", receiptSha256: SHA256.hex(recordingB)))
    #expect(try queue.pending() == [entry])
    #expect(try queue.recording(runId: "run-a") == recordingA)

    #expect(try queue.acknowledge(entry, receiptRunId: "run-a", receiptSha256: sha))
    #expect(try queue.pending().isEmpty)
}

@Test func enqueueOfTheSameRecordingTwiceIsIdempotent() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    let sha = SHA256.hex(recordingA)
    let first = try queue.enqueue(runId: "run-a", sha256: sha, recording: recordingA)
    let second = try queue.enqueue(runId: "run-a", sha256: sha, recording: recordingA)
    #expect(first == second)
    #expect(try queue.pending().count == 1)
}

@Test func aDifferentRecordingForAQueuedRunIsAConflict() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    let sha = SHA256.hex(recordingA)
    try queue.enqueue(runId: "run-a", sha256: sha, recording: recordingA)

    #expect(throws: UploadQueueError.conflict(runId: "run-a", queuedSha256: sha)) {
        try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingB), recording: recordingB)
    }
    #expect(try queue.recording(runId: "run-a") == recordingA)
}

@Test func enqueueRejectsADeclaredHashThatDoesNotMatch() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    let wrong = SHA256.hex(recordingB)
    #expect(throws: UploadQueueError.hashMismatch(declared: wrong, actual: SHA256.hex(recordingA))) {
        try queue.enqueue(runId: "run-a", sha256: wrong, recording: recordingA)
    }
    #expect(throws: UploadQueueError.invalidSha256("ABC")) {
        try queue.enqueue(runId: "run-a", sha256: "ABC", recording: recordingA)
    }
    #expect(try queue.pending().isEmpty)
}

@Test func acknowledgeRemovesTheEntryOnlyForTheUploadedHash() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    let sha = SHA256.hex(recordingA)
    try queue.enqueue(runId: "run-a", sha256: sha, recording: recordingA)

    #expect(throws: UploadQueueError.conflict(runId: "run-a", queuedSha256: sha)) {
        try queue.acknowledge(runId: "run-a", sha256: SHA256.hex(recordingB))
    }
    #expect(try queue.pending().count == 1)

    try queue.acknowledge(runId: "run-a", sha256: sha)
    #expect(try queue.pending().isEmpty)
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)

    try queue.acknowledge(runId: "run-a", sha256: sha)
    #expect(try queue.pending().isEmpty)
}

@Test func recordingDetectsAChangedFile() throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    try recordingB.write(to: directory.appendingPathComponent("run-a.lvrr"))
    #expect(throws: UploadQueueError.corrupt("run-a")) { try queue.recording(runId: "run-a") }
}

@Test(arguments: ["", "../escape", "a/b", ".hidden", "run a", String(repeating: "x", count: 129)])
func enqueueRejectsUnsafeRunIds(runId: String) throws {
    let directory = makeDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    #expect(throws: UploadQueueError.invalidRunId(runId)) {
        try queue.enqueue(runId: runId, sha256: SHA256.hex(recordingA), recording: recordingA)
    }
    #expect(!UploadQueue.isSafe(runId: runId))
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)
}

@Test func acceptsTheRunIdsThatTheWatchMakes() {
    #expect(UploadQueue.isSafe(runId: "0195b6e0-7c00-7000-8000-000000000001"))
    #expect(UploadQueue.isSafe(runId: "run_2026-12-16.1"))
}

@Test func aQueueOpensWithoutItsFolderAndTakesARecordingWhenTheDiskAllowsIt() throws {
    let base = makeDirectory()
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: base) }
    // A file in the place of the root refuses each folder in it, as a full disk does.
    let root = base.appendingPathComponent("queues", isDirectory: false)
    try Data().write(to: root)

    let queue = try UploadQueue.forOwner("runner", root: root)
    #expect(throws: UploadQueueError.self) {
        try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    }
    #expect(!RunJournal.hasSpace(in: queue.journalDirectory))

    try FileManager.default.removeItem(at: root)
    #expect(try queue.pending().isEmpty)
    try queue.enqueue(runId: "run-a", sha256: SHA256.hex(recordingA), recording: recordingA)
    #expect(try queue.pending().map(\.runId) == ["run-a"])
}
