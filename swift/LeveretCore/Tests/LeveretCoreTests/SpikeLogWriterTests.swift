import Foundation
import LeveretCore
import Testing

private struct SinkFailure: Error, LocalizedError {
    let errorDescription: String?
}

private final class RecordingSink: SpikeLogSink {
    var lines: [String] = []
    var synchronizeCount = 0
    var closeCount = 0
    var failingOperation: SpikeLogError.Operation?

    func write(_ data: Data) throws {
        if failingOperation == .write { throw SinkFailure(errorDescription: "disk full") }
        lines.append(String(decoding: data, as: UTF8.self))
    }

    func synchronize() throws {
        synchronizeCount += 1
        if failingOperation == .synchronize { throw SinkFailure(errorDescription: "sync failed") }
    }

    func close() throws {
        closeCount += 1
        if failingOperation == .close { throw SinkFailure(errorDescription: "close failed") }
    }
}

@Test func writerAppendsEachLineWithALineBreak() throws {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink)
    try writer.append("a", at: 0)
    try writer.append("b", at: 1)
    #expect(sink.lines == ["a\n", "b\n"])
    #expect(writer.failure == nil)
}

@Test func writerSynchronizesEveryIntervalAndOnClose() throws {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink, synchronizeInterval: 10)
    for second in 0...25 {
        try writer.append("row", at: Double(second))
    }
    #expect(sink.synchronizeCount == 2)
    try writer.close()
    #expect(sink.synchronizeCount == 3)
    #expect(sink.closeCount == 1)
}

@Test func aWriteErrorIsThrownAndKept() {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink)
    sink.failingOperation = .write
    let expected = SpikeLogError(operation: .write, message: "disk full")
    #expect(throws: expected) { try writer.append("row", at: 1) }
    #expect(writer.failure == expected)
}

@Test func aWriterRefusesLinesAfterAFailure() {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink)
    sink.failingOperation = .write
    let expected = SpikeLogError(operation: .write, message: "disk full")
    #expect(throws: expected) { try writer.append("row", at: 1) }
    sink.failingOperation = nil
    #expect(throws: expected) { try writer.append("row", at: 2) }
    #expect(sink.lines.isEmpty)
}

@Test func aSynchronizeErrorIsThrown() {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink, synchronizeInterval: 10)
    sink.failingOperation = .synchronize
    let expected = SpikeLogError(operation: .synchronize, message: "sync failed")
    #expect(throws: expected) { try writer.append("row", at: 10) }
    #expect(writer.failure == expected)
}

@Test func closeThrowsASynchronizeErrorAndStillClosesTheSink() {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink)
    sink.failingOperation = .synchronize
    #expect(throws: SpikeLogError(operation: .synchronize, message: "sync failed")) { try writer.close() }
    #expect(sink.closeCount == 1)
}

@Test func closeThrowsACloseError() {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink)
    sink.failingOperation = .close
    #expect(throws: SpikeLogError(operation: .close, message: "close failed")) { try writer.close() }
}

@Test func closeThrowsAnEarlierWriteErrorAndStillClosesTheSink() {
    let sink = RecordingSink()
    var writer = SpikeLogWriter(sink: sink)
    sink.failingOperation = .write
    let expected = SpikeLogError(operation: .write, message: "disk full")
    #expect(throws: expected) { try writer.append("row", at: 1) }
    sink.failingOperation = nil
    #expect(throws: expected) { try writer.close() }
    #expect(sink.closeCount == 1)
}
