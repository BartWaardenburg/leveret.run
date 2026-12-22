/// The order of the local writes and the refreshes of one account.
///
/// The phone holds the runs and the totals in separate documents that arrive in separate responses. One counter
/// numbers each write and each refresh at its start. A document keeps the number of the event that gave its value, so:
///
/// - a response never replaces a value of a later write or of a later refresh;
/// - the totals (fitness and records) count as current only when both come from a refresh that started after the
///   last change of the measured values of the runs;
/// - the totals of a refresh count only when the phone took the runs of the same refresh. Without them, the totals
///   can describe a change of another client that the runs on the phone do not show.
///
/// The phone stores the numbers with the cached documents, so both rules also hold after a restart.
public struct AccountVersions: Equatable, Sendable {
    /// A document with its own request.
    public enum Document: Hashable, Sendable {
        case runs, nextRuns, fitness, records, shoes, routes, stretches, settings, plan, scheduledRuns, preparedRunSet, workouts
        case prediction

        /// `true` for a document that the server computes from the runs.
        var isTotal: Bool { self == .fitness || self == .records }
    }

    private var counter = 0
    private var lastRefresh = 0
    private var held: [Document: Int] = [:]
    /// The number of the last event that changed the measured values of a run, or added or removed a run.
    public private(set) var runsMeasuredAt = 0

    /// The versions of an account without a document.
    public init() {}

    /// The versions of the cached documents of an account. `nil` stands for a missing document.
    public init(runsMeasuredAt: Int?, fitness: Int?, records: Int?, prediction: Int? = nil) {
        self.runsMeasuredAt = runsMeasuredAt ?? 0
        held[.fitness] = fitness
        held[.records] = records
        held[.prediction] = prediction
        counter = max(self.runsMeasuredAt, fitness ?? 0, records ?? 0, prediction ?? 0)
    }

    /// The number of the event that gave the value of `document`, or 0 without a value.
    public func version(of document: Document) -> Int { held[document] ?? 0 }

    /// `true` when no run changed its measured values after the refresh of the fitness or of the records.
    public var totalsAreCurrent: Bool {
        min(version(of: .fitness), version(of: .records)) >= runsMeasuredAt
    }

    /// `true` when no run changed its measured values after the request of the prediction.
    public var predictionIsCurrent: Bool { version(of: .prediction) >= runsMeasuredAt }

    /// Numbers a refresh of every document. Call it before the requests start.
    public mutating func beginRefresh() -> Int {
        lastRefresh = beginRequest()
        return lastRefresh
    }

    /// Numbers a request for one document. Call it before the request starts.
    public mutating func beginRequest() -> Int {
        counter += 1
        return counter
    }

    /// `true` while no later refresh started.
    public func isLatest(refresh: Int) -> Bool { refresh == lastRefresh }

    /// Takes the response of `document` from the request `number`.
    ///
    /// Returns `false` when a later write or a later request gave the value on the phone. A total also gives `false`
    /// when the runs on the phone are not from the request `number`, so take the runs first.
    /// The caller drops a refused response.
    public mutating func accept(_ document: Document, from number: Int) -> Bool {
        guard number > version(of: document) else { return false }
        if document.isTotal, version(of: .runs) != number { return false }
        held[document] = number
        return true
    }

    /// Records a write of `document` that the server accepted.
    public mutating func recordWrite(_ document: Document) {
        held[document] = beginRequest()
    }

    /// Records that the present value of the runs has other measured values than the value before it.
    public mutating func recordMeasuredChange() {
        runsMeasuredAt = max(runsMeasuredAt, version(of: .runs))
    }
}
