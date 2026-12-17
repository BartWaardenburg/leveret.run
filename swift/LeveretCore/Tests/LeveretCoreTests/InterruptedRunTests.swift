import Foundation
import LeveretCore
import Testing

private func makeDirectory() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("interrupted-run-\(UUID().uuidString)", isDirectory: true)
}

private func identity(_ runId: String, startedAt: Int64) -> WatchRunIdentity {
    WatchRunIdentity(
        runId: runId,
        preparedRunId: "prepared-1",
        family: .reps,
        powerSource: .pod,
        device: "Apple Watch",
        startedAt: startedAt
    )
}

private let steps = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 4), target: .power(minWatts: 190, maxWatts: 220)),
    PreparedStep(name: "Rep 1", kind: .work, end: .time(seconds: 6), target: .power(minWatts: 280, maxWatts: 300)),
    PreparedStep(name: "Cool-down", kind: .coolDown, end: .button, target: .none),
]

private func sample(_ second: Int) -> WatchRunSample {
    WatchRunSample(
        elapsedSec: Double(second),
        distanceM: Double(second) * 4,
        powerW: 200 + Double(second),
        heartRateBpm: 140,
        speedMps: 4,
        cadenceSpm: 176,
        buttonPressed: second == 14
    )
}

@Test func anInterruptedRunListsItsNameAndLastSampleWithTheNewestStartFirst() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let older = try RunJournal.start(directory: root, identity: identity("run-a", startedAt: 1_000), steps: steps)
    try older.append(sample(0))
    let newer = try RunJournal.start(
        directory: root,
        identity: identity("run-b", startedAt: 2_000),
        steps: steps,
        name: "5x4m Threshold"
    )
    for second in 0..<7 {
        try newer.append(sample(second))
    }

    let runs = RunJournal.interrupted(in: root)
    #expect(runs.map(\.identity.runId) == ["run-b", "run-a"])
    let first = try #require(runs.first)
    #expect(first.name == "5x4m Threshold")
    #expect(first.sampleCount == 7)
    #expect(first.elapsedSec == 6)
    #expect(first.distanceM == 24)
    #expect(first.steps == steps)
    #expect(runs.last?.name == nil)
}

@Test func aResumedRunGivesTheSameRecordingAsARunWithoutInterruption() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = try UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")
    let runIdentity = identity("run-resume", startedAt: 3_000)

    var reference = WatchRunRecorder(identity: runIdentity, steps: steps)
    for second in 0..<16 {
        reference.record(sample(second))
    }
    let expected = try reference.finish()

    var journal: RunJournal? = try RunJournal.start(directory: journalDirectory, identity: runIdentity, steps: steps)
    for second in 0..<8 {
        try journal?.append(sample(second))
    }
    // The application stops here without a finish.
    journal = nil

    let run = try #require(RunJournal.interrupted(in: journalDirectory).first)
    let resumed = try RunJournal.resume(run)
    #expect(resumed.lastSample == sample(7))
    #expect(resumed.recorder.state.activeStepIndex == 1)
    var recorder = resumed.recorder
    for second in 8..<16 {
        recorder.record(sample(second))
        try resumed.journal.append(sample(second))
    }
    #expect(try recorder.finish().data == expected.data)

    // The journal holds the samples from before and after the resume.
    #expect(RunJournal.save(run, into: queue) == .queued(runId: runIdentity.runId))
    #expect(try queue.recording(runId: runIdentity.runId) == expected.data)
    #expect(RunJournal.interrupted(in: journalDirectory).isEmpty)
}

@Test func aResumeRemovesALineThatACrashCutShort() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let runIdentity = identity("run-cut", startedAt: 4_000)
    let journal = try RunJournal.start(directory: root, identity: runIdentity, steps: steps)
    for second in 0..<3 {
        try journal.append(sample(second))
    }
    let handle = try FileHandle(forWritingTo: journal.url)
    try handle.seekToEnd()
    try handle.write(contentsOf: Data(#"{"elapsedSec":3,"dista"#.utf8))
    try handle.close()

    let run = try #require(RunJournal.interrupted(in: root).first)
    #expect(run.sampleCount == 3)
    let resumed = try RunJournal.resume(run)
    try resumed.journal.append(sample(3))

    let after = try #require(RunJournal.interrupted(in: root).first)
    #expect(after.sampleCount == 4)
    #expect(after.elapsedSec == 3)
}

@Test func saveAsIsQueuesTheRecordingOfTheJournalAndRemovesIt() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = try UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")
    let runIdentity = identity("run-save", startedAt: 5_000)

    var reference = WatchRunRecorder(identity: runIdentity, steps: steps)
    let journal = try RunJournal.start(directory: journalDirectory, identity: runIdentity, steps: steps, name: "Easy")
    for second in 0..<5 {
        reference.record(sample(second))
        try journal.append(sample(second))
    }
    let expected = try reference.finish()

    let run = try #require(RunJournal.interrupted(in: journalDirectory).first)
    #expect(RunJournal.save(run, into: queue) == .queued(runId: runIdentity.runId))
    #expect(try queue.pending().map(\.sha256) == [expected.sha256])
    #expect(try FileManager.default.contentsOfDirectory(atPath: journalDirectory.path).isEmpty)
}

@Test func aJournalWithoutAHeaderIsNotAnInterruptedRun() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try Data("garbage\n".utf8).write(to: root.appendingPathComponent("broken.journal"))
    _ = try RunJournal.start(directory: root, identity: identity("run-empty", startedAt: 6_000), steps: steps)

    let runs = RunJournal.interrupted(in: root)
    #expect(runs.map(\.identity.runId) == ["run-empty"])
    #expect(runs.first?.sampleCount == 0)
}

@Test func aJournalOfAnOlderBuildWithoutANameStillDecodes() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let header = #"{"identity":{"device":"Apple Watch","powerSource":"watch","runId":"run-old","startedAt":7000},"steps":[],"version":1}"#
    let line = #"{"buttonPressed":false,"distanceM":12,"elapsedSec":3}"#
    try Data("\(header)\n\(line)\n".utf8).write(to: root.appendingPathComponent("run-old.journal"))

    let run = try #require(RunJournal.interrupted(in: root).first)
    #expect(run.name == nil)
    #expect(run.sampleCount == 1)
    #expect(run.distanceM == 12)
}
