import Foundation
import LeveretCore
import Testing

private func makeDirectory() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("run-journal-\(UUID().uuidString)", isDirectory: true)
}

private let identity = WatchRunIdentity(
    runId: "run-journal-1",
    preparedRunId: "prepared-1",
    family: .reps,
    powerSource: .pod,
    device: "Apple Watch",
    startedAt: 1_797_408_000_000
)

private let steps = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 3), target: .power(minWatts: 190, maxWatts: 220)),
    PreparedStep(name: "Rep 1", kind: .work, end: .distance(meters: 20), target: .pace(minSecondsPerKilometer: 240, maxSecondsPerKilometer: 260)),
    PreparedStep(name: "Cool-down", kind: .coolDown, end: .button, target: .none),
]

private func sample(_ second: Int) -> WatchRunSample {
    WatchRunSample(
        elapsedSec: Double(second),
        distanceM: Double(second) * 4,
        powerW: second == 2 ? .nan : 200 + Double(second),
        heartRateBpm: second == 1 ? nil : 140,
        speedMps: 4,
        cadenceSpm: 176,
        buttonPressed: second == 9
    )
}

@Test func aJournalAfterACrashRecoversTheSameRecordingIntoTheQueue() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")

    var recorder = WatchRunRecorder(identity: identity, steps: steps)
    var journal: RunJournal? = try RunJournal.start(directory: journalDirectory, identity: identity, steps: steps)
    for second in 0..<12 {
        recorder.record(sample(second))
        try journal?.append(sample(second))
    }
    // The process stops here: the journal file stays and the run never reaches `finish()`.
    journal = nil
    var expected = recorder
    let reference = try expected.finish()

    let results = RunJournal.recover(in: journalDirectory, into: queue)
    #expect(results == [.queued(runId: identity.runId)])
    let entry = try #require(try queue.pending().first)
    #expect(entry.runId == identity.runId)
    #expect(entry.sha256 == reference.sha256)
    #expect(try queue.recording(runId: identity.runId) == reference.data)
    #expect(try FileManager.default.contentsOfDirectory(atPath: journalDirectory.path).isEmpty)
}

@Test func recoverySkipsALineThatACrashCutShort() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")

    var recorder = WatchRunRecorder(identity: identity, steps: steps)
    let journal = try RunJournal.start(directory: journalDirectory, identity: identity, steps: steps)
    for second in 0..<5 {
        recorder.record(sample(second))
        try journal.append(sample(second))
    }
    let handle = try FileHandle(forWritingTo: journal.url)
    try handle.seekToEnd()
    try handle.write(contentsOf: Data(#"{"elapsedSec":5,"dista"#.utf8))
    try handle.close()

    let reference = try recorder.finish()
    #expect(RunJournal.recover(in: journalDirectory, into: queue) == [.queued(runId: identity.runId)])
    #expect(try queue.recording(runId: identity.runId) == reference.data)
}

@Test func recoveryOfARecordingThatIsAlreadyQueuedIsIdempotent() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")

    var recorder = WatchRunRecorder(identity: identity, steps: steps)
    let journal = try RunJournal.start(directory: journalDirectory, identity: identity, steps: steps)
    for second in 0..<4 {
        recorder.record(sample(second))
        try journal.append(sample(second))
    }
    // The run reached the queue, but the process stopped before it removed the journal.
    let finished = try recorder.finish()
    try queue.enqueue(runId: identity.runId, sha256: finished.sha256, recording: finished.data)

    #expect(RunJournal.recover(in: journalDirectory, into: queue) == [.queued(runId: identity.runId)])
    #expect(try queue.pending().count == 1)
}

@Test func aJournalWithoutSamplesIsRemovedAndAJournalWithoutHeaderStays() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")

    _ = try RunJournal.start(directory: journalDirectory, identity: identity, steps: steps)
    try Data("garbage\n".utf8).write(to: journalDirectory.appendingPathComponent("broken.journal"))

    let results = RunJournal.recover(in: journalDirectory, into: queue)
    #expect(results == [
        .failed(fileName: "broken.journal", reason: "The journal has no header."),
        .empty(runId: identity.runId),
    ])
    #expect(try FileManager.default.contentsOfDirectory(atPath: journalDirectory.path) == ["broken.journal"])
    #expect(try queue.pending().isEmpty)
}

@Test func discardRemovesTheJournal() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let journal = try RunJournal.start(directory: root, identity: identity, steps: steps)
    try journal.append(sample(0))
    journal.discard()
    #expect(!FileManager.default.fileExists(atPath: journal.url.path))
}

/// An older build wrote a press during a timed step, and that press ended nothing. Its journal must keep its steps.
@Test func aPressOfAnOlderJournalEndsOnlyAButtonStep() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")
    var journal: RunJournal? = try RunJournal.start(directory: journalDirectory, identity: identity, steps: steps)
    let url = try #require(journal?.url)
    journal = nil
    let handle = try FileHandle(forWritingTo: url)
    try handle.seekToEnd()
    for second in 0..<12 {
        let line = "{\"buttonPressed\":\(second == 1 || second == 10),\"distanceM\":\(second * 4),\"elapsedSec\":\(second)}\n"
        try handle.write(contentsOf: Data(line.utf8))
    }
    try handle.close()

    #expect(RunJournal.recover(in: journalDirectory, into: queue) == [.queued(runId: identity.runId)])
    let events = try RecordingCodec.decode(try queue.recording(runId: identity.runId)).header.stepEvents
    #expect(events.map(\.endedAtSec) == [3, 8, 10])
}

@Test func aLapSurvivesACrash() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let journalDirectory = root.appendingPathComponent("journal")
    let journal = try RunJournal.start(directory: journalDirectory, identity: identity, steps: steps)
    for second in 0..<3 {
        try journal.append(WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 4, buttonPressed: second == 1))
    }
    let run = try #require(RunJournal.interrupted(in: journalDirectory).first)
    let resumed = try RunJournal.resume(run)
    #expect(resumed.recorder.completedSteps.map(\.endedAtSec) == [1])
    #expect(resumed.recorder.activeStep?.name == "Rep 1")
}
