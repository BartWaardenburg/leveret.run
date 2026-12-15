import Foundation

/// The storage under a ``SpikeLogWriter``, for example a file handle.
public protocol SpikeLogSink {
    /// Writes `data` after the data that is already in the sink.
    func write(_ data: Data) throws
    /// Moves the written data to permanent storage.
    func synchronize() throws
    /// Closes the sink. The writer calls no other method after this one.
    func close() throws
}

/// A failed operation on the storage of a spike log.
public struct SpikeLogError: Error, Hashable, Sendable {
    /// The operation that failed.
    public enum Operation: Hashable, Sendable {
        case create
        case write
        case synchronize
        case close
    }

    /// The operation that failed.
    public let operation: Operation
    /// The description of the cause.
    public let message: String

    /// Creates an error.
    public init(operation: Operation, message: String) {
        self.operation = operation
        self.message = message
    }
}

/// Writes the lines of a spike log to a sink, and moves them to permanent storage at intervals.
///
/// The writer keeps the first error. After an error it writes no more lines and throws that error again,
/// so a log never has a hole that nobody saw.
public struct SpikeLogWriter<Sink: SpikeLogSink> {
    /// The seconds between two calls of ``SpikeLogSink/synchronize()``.
    public let synchronizeInterval: Double
    /// The first error of the sink, or `nil`.
    public private(set) var failure: SpikeLogError?

    private let sink: Sink
    private var lastSynchronize: Double = 0
    private var isClosed = false

    /// Creates a writer on `sink`.
    public init(sink: Sink, synchronizeInterval: Double = 10) {
        self.sink = sink
        self.synchronizeInterval = synchronizeInterval
    }

    /// Writes `line` and a line break. `time` is the seconds from the start of the session.
    ///
    /// The writer synchronizes the sink when ``synchronizeInterval`` or more seconds passed since the last synchronize.
    public mutating func append(_ line: String, at time: Double) throws(SpikeLogError) {
        if let failure { throw failure }
        if isClosed { throw remember(SpikeLogError(operation: .write, message: "The log is closed.")) }
        do {
            try sink.write(Data((line + "\n").utf8))
        } catch {
            throw remember(SpikeLogError(operation: .write, message: error.localizedDescription))
        }
        guard time - lastSynchronize >= synchronizeInterval else { return }
        lastSynchronize = time
        do {
            try sink.synchronize()
        } catch {
            throw remember(SpikeLogError(operation: .synchronize, message: error.localizedDescription))
        }
    }

    /// Synchronizes and closes the sink.
    ///
    /// The writer closes the sink also after an error. It throws the first error of the log.
    public mutating func close() throws(SpikeLogError) {
        guard !isClosed else { return }
        isClosed = true
        if failure == nil {
            do {
                try sink.synchronize()
            } catch {
                remember(SpikeLogError(operation: .synchronize, message: error.localizedDescription))
            }
        }
        do {
            try sink.close()
        } catch {
            remember(SpikeLogError(operation: .close, message: error.localizedDescription))
        }
        if let failure { throw failure }
    }

    @discardableResult
    private mutating func remember(_ error: SpikeLogError) -> SpikeLogError {
        if failure == nil {
            failure = error
        }
        return failure ?? error
    }
}
