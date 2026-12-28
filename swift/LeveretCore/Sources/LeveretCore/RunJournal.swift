import Foundation

/// A failed operation of a ``RunJournal``.
public enum RunJournalError: Error, Equatable, Sendable {
    /// The run identifier is not a safe file name.
    case invalidRunId(String)
    /// A file operation failed.
    case storage(operation: String, message: String)
}

/// The result of the recovery of one journal.
public enum RunJournalRecovery: Equatable, Sendable {
    /// The journal became a recording in the upload queue, and the journal file is gone.
    case queued(runId: String)
    /// The journal had no sample, so the recovery removed it.
    case empty(runId: String)
    /// The journal or the queue failed. The journal file stays for a later attempt.
    case failed(fileName: String, reason: String)
}

/// A run that stopped without a finish, for example after a crash of the application.
///
/// The watch shows it at the next launch. The runner resumes it with ``RunJournal/resume(_:unit:)``,
/// or saves it as is with ``RunJournal/save(_:into:)``.
public struct InterruptedRun: Hashable, Sendable {
    /// The journal file of the run.
    public let url: URL
    public let identity: WatchRunIdentity
    public let steps: [PreparedStep]
    /// The name of the run, or `nil` for a journal without a name.
    public let name: String?
    /// The number of samples that the journal holds.
    public let sampleCount: Int
    /// The moving seconds of the last sample.
    public let elapsedSec: Double
    /// The distance of the last sample, in meters.
    public let distanceM: Double
    /// The route of the run, or `nil` for a run without a route.
    public let route: WatchRouteFile?

    public init(
        url: URL,
        identity: WatchRunIdentity,
        steps: [PreparedStep],
        name: String?,
        sampleCount: Int,
        elapsedSec: Double,
        distanceM: Double,
        route: WatchRouteFile? = nil
    ) {
        self.url = url
        self.identity = identity
        self.steps = steps
        self.name = name
        self.sampleCount = sampleCount
        self.elapsedSec = elapsedSec
        self.distanceM = distanceM
        self.route = route
    }

    /// The run without the name of its workout and its route, for a phone without the account of the run.
    public var withoutNames: InterruptedRun {
        InterruptedRun(
            url: url, identity: identity, steps: steps, name: nil,
            sampleCount: sampleCount, elapsedSec: elapsedSec, distanceM: distanceM
        )
    }
}

/// What the watch does with the runs that stopped without a finish.
public struct InterruptedRunChoice: Hashable, Sendable {
    /// The run that waits for the choice of the runner, or `nil`.
    public let offered: InterruptedRun?
    /// The runs that go to the upload queue of their owner as they are.
    public let saved: [InterruptedRun]

    /// Chooses from `runs` with the newest start first.
    ///
    /// The newest run with a sample waits for the runner. With another account on the phone the watch shows no run
    /// of the owner, so each run goes to the upload queue.
    public init(_ runs: [InterruptedRun], phone: WatchPhoneAccount.Presence) {
        let newest = phone == .other ? nil : runs.first { $0.sampleCount > 0 }
        offered = newest
        saved = runs.filter { $0 != newest }
    }
}

/// The interrupted run that the watch holds, and what the runner does with it.
public enum InterruptedOffer: Hashable, Sendable {
    case none
    /// The run waits for the choice of the runner.
    case offered(InterruptedRun)
    /// A resume of the run started. The run is not in a recording yet.
    case resuming(InterruptedRun)

    /// The run that the watch can show and save, or `nil` while a resume runs.
    public var run: InterruptedRun? { if case let .offered(run) = self { run } else { nil } }

    /// A resume of the offered run starts.
    public mutating func beginResume() { if case let .offered(run) = self { self = .resuming(run) } }

    /// The resume ended. A resume that did not start the run offers the run again.
    public mutating func endResume(started: Bool) {
        guard case let .resuming(run) = self else { return }
        self = started ? .none : .offered(run)
    }
}

/// The place of the runner at one moving second of a run.
public struct RunPosition: Hashable, Sendable {
    public let elapsedSec: Double
    public let point: GeoPoint
    /// The horizontal accuracy in meters, or `nil` for a position of a journal that does not hold it.
    public let accuracyM: Double?

    public init(elapsedSec: Double, point: GeoPoint, accuracyM: Double? = nil) {
        self.elapsedSec = elapsedSec
        self.point = point
        self.accuracyM = accuracyM
    }
}

/// A journal that is open again for a run that continues after an interruption.
public struct ResumedRun {
    /// The journal, open for the next samples.
    public let journal: RunJournal
    /// The recorder after the replay of the samples in the journal.
    public let recorder: WatchRunRecorder
    /// The last sample in the journal, or `nil` for a journal without a sample.
    public let lastSample: WatchRunSample?
    /// The splitter after the replay of the samples in the journal, on the course distance.
    public let splitter: DistanceSplitter
    /// The last course marker offset in the journal in meters, or 0 without a marker.
    public let courseOffsetM: Double
    /// The distance source that the run locked at its start, or `nil` for a journal of an older build.
    public let distanceSource: DistanceSourceLock?
    /// The closed power gaps in the journal, in order.
    public let powerGaps: [PowerGap]
    /// The start of the power gap that was open at the interruption, or `nil` without an open gap.
    public let openPowerGapStart: Double?
    /// The positions of the samples in the journal, in order, so the route page finds its place again.
    public let positions: [RunPosition]

    /// The moving seconds at which the run continues: one second after the last sample, or 0 without a sample.
    public var movingSeconds: Double {
        lastSample.map { $0.elapsedSec.rounded(.down) + 1 } ?? 0
    }

    /// Returns the power gap tracker of the run after the interruption.
    ///
    /// The tracker keeps the closed gaps of the journal. A gap that was open at the interruption stays
    /// open, so it continues to grow until the next reading. Without an open gap, the last reading is
    /// at ``movingSeconds``: the time before the interruption is then not a gap.
    public func powerGapTracker(limit: Double = 3) -> PowerGapTracker {
        PowerGapTracker(limit: limit, gaps: powerGaps, lastReading: openPowerGapStart ?? movingSeconds)
    }
}

/// A journal on disk of one run in progress, so a crash of the application loses no sample.
///
/// The journal is a file of JSON lines in ``directory``: the first line holds the identity, the
/// steps, the distance source and the route of the run. Each next line holds one ``WatchRunSample``, the course
/// marker offset of a race after a marker snap, or a power gap of the locked pod. ``recover(in:into:)`` replays the samples through a new
/// ``WatchRunRecorder``. The recorder is deterministic, so the replay gives the same recording as
/// the run. A line that does not decode, such as a line that a crash cut short, is skipped.
public final class RunJournal {
    /// The file extension of a journal.
    public static let fileExtension = "journal"
    /// The journal flushes the file to storage after this number of samples.
    private static let syncInterval = 10

    /// The free space that a long run needs for its journal and its recording, with a margin.
    public static let neededBytes = 8_000_000

    public let url: URL
    private var handle: FileHandle
    /// The length of the file up to the end of its last complete line.
    private var length: UInt64
    /// `true` after a refused write. The next write then opens the file again.
    private var isBroken = false
    private var unsyncedLines = 0

    private struct Header: Codable {
        let version: Int
        let identity: WatchRunIdentity
        let steps: [PreparedStep]
        /// The name of the run. A journal of an older build has no name.
        let name: String?
        /// The distance source that the run locked. A journal of an older build has no distance source.
        let distanceSource: DistanceSourceLock?
        /// The route of the run, or `nil` for a run without a route.
        let routeId: String?
        let routeHash: String?

        init(identity: WatchRunIdentity, steps: [PreparedStep], name: String?, distanceSource: DistanceSourceLock?, route: WatchRouteFile?) {
            version = 1
            self.identity = identity
            self.steps = steps
            self.name = name
            self.distanceSource = distanceSource
            routeId = route?.routeId
            routeHash = route?.hash
        }

        /// Only the version and the identity are necessary to recover a run. A damaged plan, name or route gives
        /// a run without it, because an unreadable header hides the recording.
        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            version = try container.decode(Int.self, forKey: .version)
            identity = try container.decode(WatchRunIdentity.self, forKey: .identity)
            steps = (try? container.decode([PreparedStep].self, forKey: .steps)) ?? []
            name = try? container.decode(String.self, forKey: .name)
            distanceSource = try? container.decode(DistanceSourceLock.self, forKey: .distanceSource)
            routeId = try? container.decode(String.self, forKey: .routeId)
            routeHash = try? container.decode(String.self, forKey: .routeHash)
        }

        var route: WatchRouteFile? {
            guard let routeId, let routeHash else { return nil }
            return WatchRouteFile(routeId: routeId, hash: routeHash)
        }
    }

    /// The line of a course marker snap: the offset between the course and the measured distance.
    private struct CourseOffsetLine: Codable {
        let courseOffsetM: Double
    }

    /// The line of a power gap of the locked pod. An open gap has no end.
    private struct PowerGapLine: Codable {
        let powerGapStartSec: Double
        let powerGapEndSec: Double?
    }

    /// One line after the header, in the order of the file.
    enum Entry {
        case sample(WatchRunSample)
        case courseOffset(Double)
        case powerGap(start: Double, end: Double?)
    }

    private struct Contents {
        let header: Header
        let entries: [Entry]

        var samples: [WatchRunSample] {
            entries.compactMap { entry in
                if case let .sample(sample) = entry { return sample }
                return nil
            }
        }
    }

    init(url: URL, handle: FileHandle) throws {
        self.url = url
        self.handle = handle
        length = try handle.offset()
    }

    deinit {
        try? handle.close()
    }

    /// Creates the journal of a run in `directory`, writes its header and flushes it to storage.
    public static func start(
        directory: URL,
        identity: WatchRunIdentity,
        steps: [PreparedStep],
        name: String? = nil,
        distanceSource: DistanceSourceLock? = nil,
        route: WatchRouteFile? = nil
    ) throws(RunJournalError) -> RunJournal {
        guard UploadQueue.isSafe(runId: identity.runId) else { throw .invalidRunId(identity.runId) }
        let url = directory.appendingPathComponent("\(identity.runId).\(fileExtension)", isDirectory: false)
        let header = Header(identity: identity, steps: steps, name: name, distanceSource: distanceSource, route: route)
        let line = try encodeLine(header)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try line.write(to: url, options: .atomic)
            let handle = try FileHandle(forWritingTo: url)
            try handle.seekToEnd()
            try handle.synchronize()
            return try RunJournal(url: url, handle: handle)
        } catch {
            throw .storage(operation: "start", message: error.localizedDescription)
        }
    }

    /// Returns `true` when `directory` has `bytes` of free space and takes a file, so a run can keep a journal there.
    public static func hasSpace(in directory: URL, for bytes: Int = neededBytes) -> Bool {
        let probe = directory.appendingPathComponent("space.probe", isDirectory: false)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let free = try FileManager.default.attributesOfFileSystem(forPath: directory.path)[.systemFreeSize] as? NSNumber
            if let free, free.int64Value < Int64(bytes) { return false }
            try Data([0]).write(to: probe)
            try FileManager.default.removeItem(at: probe)
            return true
        } catch {
            return false
        }
    }

    /// Appends one sample to the journal.
    public func append(_ sample: WatchRunSample) throws(RunJournalError) {
        try append([.sample(sample)])
    }

    /// Appends the course marker offset of a race after a marker snap, so a resume restores it.
    public func appendCourseOffset(_ offsetM: Double) throws(RunJournalError) {
        try append([.courseOffset(offsetM)])
    }

    /// Appends a power gap of the locked pod in moving seconds, so a resume restores it.
    ///
    /// The run appends the gap without an end when the gap opens, and again with its end when the
    /// next reading closes it.
    public func appendPowerGap(start: Double, end: Double?) throws(RunJournalError) {
        try append([.powerGap(start: start, end: end)])
    }

    /// Appends all of `entries` or none of them.
    ///
    /// A full disk can refuse a part of a write. The journal then removes that part, so the next line does not
    /// continue a line that the disk cut short.
    func append(_ entries: [Entry]) throws(RunJournalError) {
        var lines = Data()
        var syncs = false
        for entry in entries {
            switch entry {
            case let .sample(sample):
                lines.append(try Self.encodeLine(sample))
            case let .courseOffset(offset):
                lines.append(try Self.encodeLine(CourseOffsetLine(courseOffsetM: offset)))
                syncs = true
            case let .powerGap(start, end):
                lines.append(try Self.encodeLine(PowerGapLine(powerGapStartSec: start, powerGapEndSec: end)))
                syncs = true
            }
        }
        do {
            if isBroken { try reopen() }
            try handle.write(contentsOf: lines)
            unsyncedLines += entries.count
            if syncs || unsyncedLines >= Self.syncInterval {
                try handle.synchronize()
                unsyncedLines = 0
            }
            length += UInt64(lines.count)
        } catch {
            isBroken = true
            try? handle.truncate(atOffset: length)
            throw .storage(operation: "append", message: error.localizedDescription)
        }
    }

    /// Opens the file again after a refused write, at the end of its last complete line.
    private func reopen() throws {
        let next = try FileHandle(forWritingTo: url)
        try next.truncate(atOffset: length)
        try next.seek(toOffset: length)
        try? handle.close()
        handle = next
        isBroken = false
    }

    /// Closes and removes the journal, after the recording is safe in the upload queue.
    public func discard() {
        try? handle.close()
        try? FileManager.default.removeItem(at: url)
    }

    /// Turns each journal in `directory` into a recording in `queue`, and removes each journal
    /// that the queue accepted.
    @discardableResult
    public static func recover(in directory: URL, into queue: UploadQueue) -> [RunJournalRecovery] {
        journalURLs(in: directory).map { recoverFile($0, into: queue) }
    }

    /// Lists the runs in `directory` that stopped without a finish, the most recent start first.
    ///
    /// The list skips a journal without a readable header. A journal without a sample is in the
    /// list with a ``InterruptedRun/sampleCount`` of 0, so the caller can remove it.
    public static func interrupted(in directory: URL) -> [InterruptedRun] {
        journalURLs(in: directory)
            .compactMap { url -> InterruptedRun? in
                guard let contents = read(url) else { return nil }
                let last = contents.samples.last
                return InterruptedRun(
                    url: url,
                    identity: contents.header.identity,
                    steps: contents.header.steps,
                    name: contents.header.name,
                    sampleCount: contents.samples.count,
                    elapsedSec: last?.elapsedSec ?? 0,
                    distanceM: last?.distanceM ?? 0,
                    route: contents.header.route
                )
            }
            .sorted { $0.identity.startedAt > $1.identity.startedAt }
    }

    /// Removes each journal in `directory` whose run is already in `queue`, and returns the run identifiers.
    ///
    /// A crash after the enqueue of a finished run and before the removal of its journal leaves both.
    /// A resume of that journal would record more samples under the same run identifier, so the
    /// queue would refuse the new recording as a conflict. The queued recording is the run.
    @discardableResult
    public static func removeQueued(in directory: URL, queue: UploadQueue) -> [String] {
        guard let queued = try? Set(queue.pending().map(\.runId)) else { return [] }
        return journalURLs(in: directory).compactMap { url -> String? in
            guard let runId = readHeader(url)?.identity.runId, queued.contains(runId) else { return nil }
            guard (try? FileManager.default.removeItem(at: url)) != nil else { return nil }
            return runId
        }
    }

    /// Turns the journal of `run` into a recording in `queue` and removes the journal.
    @discardableResult
    public static func save(_ run: InterruptedRun, into queue: UploadQueue) -> RunJournalRecovery {
        recoverFile(run.url, into: queue)
    }

    /// Opens the journal of `run` again for the next samples, and replays its samples into a new
    /// recorder and a new splitter for splits of one `unit`.
    ///
    /// A crash can stop the write of the last line. When the last line is complete and only its
    /// newline is missing, the resume adds the newline and keeps the line. When the last line is
    /// cut short, the resume removes it. The next sample then starts on a new line.
    public static func resume(_ run: InterruptedRun, unit: DistanceUnitChoice = .km) throws(RunJournalError) -> ResumedRun {
        guard let contents = read(run.url) else {
            throw .storage(operation: "resume", message: "The journal has no header.")
        }
        let journal: RunJournal
        do {
            let data = try Data(contentsOf: run.url)
            let tailStart = data.lastIndex(of: UInt8(ascii: "\n")).map { $0 + 1 } ?? data.startIndex
            let tail = data[tailStart...]
            let handle = try FileHandle(forWritingTo: run.url)
            if tail.isEmpty || isCompleteLine(Data(tail)) {
                try handle.seekToEnd()
                if !tail.isEmpty {
                    try handle.write(contentsOf: Data([UInt8(ascii: "\n")]))
                }
            } else {
                try handle.truncate(atOffset: UInt64(tailStart - data.startIndex))
                try handle.seekToEnd()
            }
            try handle.synchronize()
            journal = try RunJournal(url: run.url, handle: handle)
        } catch {
            throw .storage(operation: "resume", message: error.localizedDescription)
        }
        var recorder = WatchRunRecorder(identity: contents.header.identity, steps: contents.header.steps)
        var splitter = DistanceSplitter(unit: unit)
        var courseOffsetM = 0.0
        var powerGaps: [PowerGap] = []
        var openPowerGapStart: Double?
        for entry in contents.entries {
            switch entry {
            case let .sample(sample):
                recorder.record(sample)
                splitter.record(
                    elapsedSec: sample.elapsedSec,
                    distanceM: max(sample.distanceM + courseOffsetM, 0),
                    powerW: sample.powerW
                )
            case let .courseOffset(offset):
                courseOffsetM = offset
            case let .powerGap(start, end?):
                powerGaps.append(PowerGap(start: start, length: end - start))
                if openPowerGapStart == start { openPowerGapStart = nil }
            case let .powerGap(start, nil):
                openPowerGapStart = start
            }
        }
        return ResumedRun(
            journal: journal,
            recorder: recorder,
            lastSample: contents.samples.last,
            splitter: splitter,
            courseOffsetM: courseOffsetM,
            distanceSource: contents.header.distanceSource,
            powerGaps: powerGaps,
            openPowerGapStart: openPowerGapStart,
            positions: contents.samples.compactMap { sample in
                guard let lat = sample.lat, let lon = sample.lon else { return nil }
                return RunPosition(
                    elapsedSec: sample.elapsedSec, point: GeoPoint(lat: lat, lon: lon), accuracyM: sample.horizontalAccuracyM
                )
            }
        )
    }

    /// The run identifiers of the journals in `directory` that hold a line after their header.
    static func runIdsWithSamples(in directory: URL) -> [String] {
        journalURLs(in: directory).compactMap { url in
            guard let data = try? Data(contentsOf: url, options: .mappedIfSafe),
                  let header = data.firstIndex(of: UInt8(ascii: "\n")), header < data.index(before: data.endIndex)
            else { return nil }
            return url.deletingPathExtension().lastPathComponent
        }
    }

    private static func journalURLs(in directory: URL) -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [])
            .filter { $0.hasSuffix(".\(fileExtension)") }
            .sorted()
            .map { directory.appendingPathComponent($0, isDirectory: false) }
    }

    /// Reads the header and the entries of a journal. A line that does not decode is skipped.
    private static func read(_ url: URL) -> Contents? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        let lines = data.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: true)
        let decoder = makeDecoder()
        guard let first = lines.first, let header = try? decoder.decode(Header.self, from: Data(first)) else {
            return nil
        }
        let entries = lines.dropFirst().compactMap { decodeEntry(Data($0), decoder: decoder) }
        return Contents(header: header, entries: entries)
    }

    /// Reads only the header of a journal.
    private static func readHeader(_ url: URL) -> Header? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        let first = data.split(separator: UInt8(ascii: "\n"), maxSplits: 1, omittingEmptySubsequences: true).first
        return first.flatMap { try? makeDecoder().decode(Header.self, from: Data($0)) }
    }

    private static func decodeEntry(_ line: Data, decoder: JSONDecoder) -> Entry? {
        if let sample = try? decoder.decode(WatchRunSample.self, from: line) {
            return .sample(sample)
        }
        if let offset = try? decoder.decode(CourseOffsetLine.self, from: line), offset.courseOffsetM.isFinite {
            return .courseOffset(offset.courseOffsetM)
        }
        if let gap = try? decoder.decode(PowerGapLine.self, from: line), gap.powerGapStartSec.isFinite {
            let end = gap.powerGapEndSec.flatMap { $0.isFinite && $0 >= gap.powerGapStartSec ? $0 : nil }
            if gap.powerGapEndSec != nil, end == nil { return nil }
            return .powerGap(start: gap.powerGapStartSec, end: end)
        }
        return nil
    }

    /// Returns `true` when `line` decodes as a header or an entry, so no byte of it is missing.
    private static func isCompleteLine(_ line: Data) -> Bool {
        let decoder = makeDecoder()
        return decodeEntry(line, decoder: decoder) != nil || (try? decoder.decode(Header.self, from: line)) != nil
    }

    private static func recoverFile(_ url: URL, into queue: UploadQueue) -> RunJournalRecovery {
        let name = url.lastPathComponent
        guard FileManager.default.isReadableFile(atPath: url.path) else {
            return .failed(fileName: name, reason: "The journal is not readable.")
        }
        guard let contents = read(url) else {
            return .failed(fileName: name, reason: "The journal has no header.")
        }
        var recorder = WatchRunRecorder(identity: contents.header.identity, steps: contents.header.steps)
        for sample in contents.samples {
            recorder.record(sample)
        }
        let runId = contents.header.identity.runId
        guard recorder.sampleCount > 0 else {
            try? FileManager.default.removeItem(at: url)
            return .empty(runId: runId)
        }
        do {
            let finished = try recorder.finish()
            try queue.enqueue(runId: runId, sha256: finished.sha256, recording: finished.data)
        } catch {
            return .failed(fileName: name, reason: String(describing: error))
        }
        try? FileManager.default.removeItem(at: url)
        return .queued(runId: runId)
    }

    private static func encodeLine(_ value: some Encodable) throws(RunJournalError) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.nonConformingFloatEncodingStrategy = .convertToString(
            positiveInfinity: "inf",
            negativeInfinity: "-inf",
            nan: "nan"
        )
        do {
            var line = try encoder.encode(value)
            line.append(UInt8(ascii: "\n"))
            return line
        } catch {
            throw .storage(operation: "encode", message: error.localizedDescription)
        }
    }

    private static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.nonConformingFloatDecodingStrategy = .convertFromString(
            positiveInfinity: "inf",
            negativeInfinity: "-inf",
            nan: "nan"
        )
        return decoder
    }
}
