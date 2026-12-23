import Foundation
@testable import LeveretCore
import Testing

private struct DiskFull: Error {}

private let identity = WatchRunIdentity(
    runId: "writer-1", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 1_797_408_000_000
)

private func sample(_ second: Int) -> WatchRunSample {
    WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 3, powerW: 200)
}

private func withDirectory(_ body: (URL) throws -> Void) throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("writer-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    try body(directory)
}

@Test func theWriterOpensTheJournalAsSoonAsTheDiskTakesIt() throws {
    try withDirectory { directory in
        var isFull = true
        let writer = RunJournalWriter {
            if isFull { throw DiskFull() }
            return try RunJournal.start(directory: directory, identity: identity, steps: [])
        }
        #expect(!writer.isSaving)
        for second in 0..<15 { writer.append(sample(second)) }
        writer.appendCourseOffset(12, atSec: 0)
        #expect(!writer.isSaving && RunJournal.interrupted(in: directory).isEmpty)
        isFull = false
        for second in 15..<25 { writer.append(sample(second)) }
        #expect(writer.isSaving)
        let run = try #require(RunJournal.interrupted(in: directory).first)
        #expect(run.sampleCount == 25)
        #expect(try RunJournal.resume(run).courseOffsetM == 12)
    }
}

@Test func theWriterAddsTheRefusedLinesLater() throws {
    try withDirectory { directory in
        _ = try RunJournal.start(directory: directory, identity: identity, steps: [])
        let url = directory.appendingPathComponent("writer-1.journal")
        // A handle for reading refuses each write, the same as a full disk.
        let handle = try FileHandle(forReadingFrom: url)
        try handle.seekToEnd()
        let writer = RunJournalWriter(try RunJournal(url: url, handle: handle))
        #expect(writer.isSaving)
        writer.append(sample(0))
        #expect(!writer.isSaving)
        for second in 1..<12 { writer.append(sample(second)) }
        #expect(writer.isSaving)
        #expect(RunJournal.interrupted(in: directory).first?.sampleCount == 12)
    }
}

@Test func aRefusedWriteLeavesNoPartOfALine() throws {
    try withDirectory { directory in
        let journal = try RunJournal.start(directory: directory, identity: identity, steps: [])
        try journal.append(sample(0))
        let url = directory.appendingPathComponent("writer-1.journal")
        let handle = try FileHandle(forReadingFrom: url)
        try handle.seekToEnd()
        let broken = try RunJournal(url: url, handle: handle)
        #expect(throws: RunJournalError.self) { try broken.append(sample(1)) }
        // The part of a line that a full disk leaves.
        let other = try FileHandle(forWritingTo: url)
        try other.seekToEnd()
        try other.write(contentsOf: Data(#"{"elapsedSec":1,"dist"#.utf8))
        try other.close()
        try broken.append(sample(2))
        let run = try #require(RunJournal.interrupted(in: directory).first)
        #expect(run.sampleCount == 2 && run.elapsedSec == 2)
    }
}

@Test func theSpaceCheckNeedsFreeBytesAndAFolderThatTakesAFile() throws {
    try withDirectory { directory in
        #expect(RunJournal.hasSpace(in: directory, for: 1000))
        #expect(!RunJournal.hasSpace(in: directory, for: Int.max))
        #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)
        let file = directory.appendingPathComponent("file")
        try Data([1]).write(to: file)
        #expect(!RunJournal.hasSpace(in: file, for: 1000))
    }
}
