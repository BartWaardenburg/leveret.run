import Foundation
import LeveretCore
import Testing

private let utc = TimeZone(identifier: "UTC") ?? .current

@Test func theHeaderCountsTheRunsTheSizeAndTheLastTry() {
    let entries = [
        UploadQueueEntry(runId: "a", sha256: "", sequence: 1, byteCount: 600_000),
        UploadQueueEntry(runId: "b", sha256: "", sequence: 2, byteCount: 660_000),
    ]
    let lastTry = Date(timeIntervalSince1970: 14 * 3600 + 5 * 60)
    let summary = UploadQueueSummary(entries: entries, lastAttempt: lastTry, otherAccountCount: 0)
    #expect(summary.header(timeZone: utc) == "2 waiting, 1.3 MB, last try 14:05")
    #expect(summary.settingsValue == "2 waiting")
    #expect(summary.accountText == nil)
}

@Test func theHeaderLeavesOutTheLastTryBeforeTheFirstPass() {
    let summary = UploadQueueSummary(waitingCount: 1, byteCount: 40_000, lastAttempt: nil, otherAccountCount: 0)
    #expect(summary.header(timeZone: utc) == "1 waiting, 0.0 MB")
}

@Test func anEmptyQueueIsAllSynced() {
    let summary = UploadQueueSummary(entries: [], lastAttempt: Date(), otherAccountCount: 0)
    #expect(summary.isSynced)
    #expect(summary.header(timeZone: utc) == "All synced")
    #expect(summary.settingsValue == "All synced")
}

@Test func runsOfOtherAccountsNeedTheirAccount() {
    #expect(UploadQueueSummary(waitingCount: 0, byteCount: 0, lastAttempt: nil, otherAccountCount: 1).accountText == "1 run needs account")
    #expect(UploadQueueSummary(waitingCount: 0, byteCount: 0, lastAttempt: nil, otherAccountCount: 3).accountText == "3 runs need account")
}

@Test func theMegabytesHaveOneDecimal() {
    #expect(UploadQueueSummary.megabytes(0) == "0.0 MB")
    #expect(UploadQueueSummary.megabytes(1_260_000) == "1.3 MB")
    #expect(UploadQueueSummary.megabytes(-5) == "0.0 MB")
}

@Test func theOtherAccountCountReadsOnlyTheQueuesOfOtherAccounts() throws {
    let root = FileManager.default.temporaryDirectory
        .appendingPathComponent("upload-root-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let mine = try UploadQueue.forOwner("me", root: root)
    let theirs = try UploadQueue.forOwner("other", root: root)
    let data = Data("recording".utf8)
    try mine.enqueue(runId: "mine-1", sha256: SHA256.hex(data), recording: data)
    try theirs.enqueue(runId: "theirs-1", sha256: SHA256.hex(data), recording: data)
    let second = Data("second".utf8)
    try theirs.enqueue(runId: "theirs-2", sha256: SHA256.hex(second), recording: second)

    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: "me") == 2)
    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: "other") == 1)
    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: nil) == 3)
    let missing = root.appendingPathComponent("missing", isDirectory: true)
    #expect(UploadQueue.otherAccountRecordingCount(root: missing, excludingOwner: nil) == 0)
}

/// The run of another account that stopped without a finish also waits for that account.
@Test func theOtherAccountCountHoldsAnUnfinishedRun() throws {
    let root = FileManager.default.temporaryDirectory
        .appendingPathComponent("upload-root-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let theirs = try UploadQueue.forOwner("other", root: root)
    func start(_ runId: String) throws -> RunJournal {
        try RunJournal.start(
            directory: theirs.journalDirectory,
            identity: WatchRunIdentity(
                runId: runId, preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 1
            ),
            steps: []
        )
    }
    // A journal without a sample gives no recording.
    let empty = try start("empty")
    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: "me") == 0)
    let open = try start("open")
    try open.append(WatchRunSample(elapsedSec: 0, distanceM: 0))
    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: "me") == 1)
    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: "other") == 0)

    // A crash after the enqueue leaves the recording and the journal of one run.
    let data = Data("recording".utf8)
    try theirs.enqueue(runId: "open", sha256: SHA256.hex(data), recording: data)
    #expect(UploadQueue.otherAccountRecordingCount(root: root, excludingOwner: "me") == 1)
    withExtendedLifetime((empty, open)) {}
}

@Test func theSizeComesFromTheFileOnDiskWhenItIsThere() throws {
    let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("upload-size-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let queue = UploadQueue(directory: directory)
    let data = Data(repeating: 7, count: 2_500_000)
    let stored = try queue.enqueue(runId: "run-1", sha256: SHA256.hex(data), recording: data)
    let wrong = UploadQueueEntry(runId: stored.runId, sha256: stored.sha256, sequence: stored.sequence, byteCount: 10)
    let missing = UploadQueueEntry(runId: "run-2", sha256: stored.sha256, sequence: 2, byteCount: 400_000)

    #expect(queue.storedByteCount(of: wrong) == 2_500_000)
    #expect(queue.storedByteCount(of: missing) == 400_000)
    let summary = UploadQueueSummary(entries: [wrong, missing], in: queue, lastAttempt: nil, otherAccountCount: 0)
    #expect(summary.byteCount == 2_900_000)
    #expect(summary.header(timeZone: utc) == "2 waiting, 2.9 MB")
}

@Test func theHeaderFieldsStayApartForTheWatchScreen() {
    let lastTry = Date(timeIntervalSince1970: 14 * 3600 + 5 * 60)
    let waiting = UploadQueueSummary(waitingCount: 2, byteCount: 1_400_000, lastAttempt: lastTry, otherAccountCount: 0)
    #expect(waiting.headerFields == ["2 waiting", "1.4 MB"])
    #expect(waiting.lastTryText(timeZone: utc) == "Last try 14:05")
    let firstPass = UploadQueueSummary(waitingCount: 1, byteCount: 0, lastAttempt: nil, otherAccountCount: 0)
    #expect(firstPass.lastTryText(timeZone: utc) == nil)
    let synced = UploadQueueSummary(waitingCount: 0, byteCount: 0, lastAttempt: lastTry, otherAccountCount: 0)
    #expect(synced.headerFields == ["All synced"])
    #expect(synced.lastTryText(timeZone: utc) == nil)
}

@Test(arguments: [(0, "Signed out", nil), (1, "Signed out, 1 run waits", "1 run waits."), (2, "Signed out, 2 runs wait", "2 runs wait.")]
    as [(Int, String, String?)])
func anEndedSessionAndAnUnpairingNameTheWaitingRuns(count: Int, line: String, question: String?) {
    let summary = UploadQueueSummary(waitingCount: count, byteCount: 0, lastAttempt: nil, otherAccountCount: 5)
    #expect(summary.sessionEndedText == line)
    #expect(summary.unpairText.map { text in question.map { text.hasPrefix($0) } ?? false } ?? (question == nil))
}

@Test func anEmptyQueueIsNotSyncedWhileRunsOfAnotherAccountWait() {
    let summary = UploadQueueSummary(waitingCount: 0, byteCount: 0, lastAttempt: nil, otherAccountCount: 2)
    #expect(summary.settingsValue == "2 runs need account")
    #expect(summary.headerFields == [])
    #expect(summary.header() == "2 runs need account")
}
