import Foundation

/// Writes the lines of a run to its ``RunJournal``, and goes on when the disk refuses them.
///
/// The run itself is in the memory of the ``WatchRunRecorder``, so a full disk never stops it. The journal is only for
/// the recovery after a crash. The writer keeps each refused line and tries again, so the journal is complete as soon
/// as the disk has space. ``isSaving`` tells the runner if a crash would lose the run.
public final class RunJournalWriter {
    /// The lines after a refused write before the writer tries again.
    static let retryInterval = 10

    /// `true` while each line of the run is on disk.
    public var isSaving: Bool { journal != nil && missed.isEmpty }

    private var journal: RunJournal?
    private let open: () throws -> RunJournal
    private var missed: [RunJournal.Entry] = []
    private var linesSinceTry = 0

    /// Opens the journal with `open`, and calls it again later when it throws.
    public init(open: @escaping () throws -> RunJournal) {
        self.open = open
        journal = try? open()
    }

    /// Continues the journal of an interrupted run.
    public init(_ journal: RunJournal) {
        self.journal = journal
        open = { journal }
    }

    public func append(_ sample: WatchRunSample) { add(.sample(sample)) }

    /// Adds the course marker offset of a race after a marker snap at `atSec` of moving time.
    public func appendCourseOffset(_ offsetM: Double, atSec: Double) { add(.courseOffset(offsetM, atSec: atSec)) }

    /// Adds a power gap of the locked pod in moving seconds. An open gap has no end.
    public func appendPowerGap(start: Double, end: Double?) { add(.powerGap(start: start, end: end)) }

    /// Closes and removes the journal, after the recording is safe in the upload queue or the runner discarded the run.
    public func discard() {
        journal?.discard()
        journal = nil
        missed = []
    }

    private func add(_ entry: RunJournal.Entry) {
        if !isSaving {
            missed.append(entry)
            linesSinceTry += 1
            guard linesSinceTry >= Self.retryInterval else { return }
            linesSinceTry = 0
            writeMissed()
            return
        }
        guard let journal, (try? journal.append([entry])) != nil else {
            missed = [entry]
            linesSinceTry = 0
            return
        }
    }

    private func writeMissed() {
        if journal == nil { journal = try? open() }
        guard let journal, (try? journal.append(missed)) != nil else { return }
        missed = []
    }
}
