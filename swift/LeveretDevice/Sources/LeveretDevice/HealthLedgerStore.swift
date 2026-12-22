import Foundation
import LeveretCore

/// The dry run of the Apple Health import of ADR 0008 for one account: the classified running workouts in
/// a ledger file.
///
/// Each `setSession` call starts a new generation. A query that started in an earlier generation checks
/// the generation and the account after each suspension, and drops its result. So a query that ends after
/// a sign-out never puts the ledger of the earlier account back in memory or on disk.
@MainActor
public final class HealthLedgerStore {
    /// The ledger file with the account that it belongs to.
    public struct Stored: Codable, Equatable, Sendable {
        public var ownerId: String?
        public var ledger: HealthLedger

        public init(ownerId: String?, ledger: HealthLedger) {
            self.ownerId = ownerId
            self.ledger = ledger
        }
    }

    /// The result of one query.
    public enum QueryOutcome: Equatable, Sendable {
        /// The query ran, and the store holds and saved this ledger.
        case updated(HealthLedger)
        /// No query ran: the demo, an access sheet that would show, or a query that is not due.
        case skipped
        case failed(HealthAccessError)
        /// The session changed during the query. The store dropped the result.
        case discarded
    }

    /// The name of the ledger file in the folder.
    public static let fileName = "ledger.json"

    private let source: any HealthWorkoutSource
    private let folder: URL?
    private var generation = 0
    private var isLive = false
    private var ownerId: String?

    /// The ledger in memory, or `nil` without a query of the account.
    public private(set) var stored: Stored?

    /// - Parameters:
    ///   - folder: the folder of the ledger file, excluded from the backup. `nil` keeps the ledger in memory only.
    public init(source: any HealthWorkoutSource, folder: URL?) {
        self.source = source
        self.folder = folder
        stored = folder.flatMap(Self.load)
    }

    /// Sets the session of the phone and starts a new generation.
    ///
    /// The store deletes the ledger in the demo, after a sign-out, and for another account.
    public func setSession(isLive: Bool, ownerId: String?) {
        generation += 1
        self.isLive = isLive
        self.ownerId = isLive ? ownerId : nil
        if !isLive || (stored != nil && ownerId != nil && stored?.ownerId != ownerId) {
            stored = nil
            deleteFile()
        }
    }

    /// Reads the running workouts since `since` and classifies them. Runs at most every 15 minutes unless `force`.
    ///
    /// - Parameters:
    ///   - willQuery: runs just before the request to Apple Health.
    ///   - known: the runs of the account, read after the answer of Apple Health.
    public func query(
        force: Bool,
        since: Date,
        nowMs: Int64,
        willQuery: () -> Void = {},
        known: () -> [KnownRun]
    ) async -> QueryOutcome {
        let generation = generation
        let owner = ownerId
        guard isLive else { return .skipped }
        let wouldShowSheet = await source.shouldRequestAccess(writeWorkouts: true)
        guard isCurrent(generation, owner: owner) else { return .discarded }
        guard !wouldShowSheet,
              force || HealthImportPlan.isQueryDue(lastQueryMs: stored?.ledger.queriedAtMs, nowMs: nowMs)
        else { return .skipped }
        willQuery()
        let runs: [HealthSourceRun]
        do {
            runs = try await source.runningWorkouts(since: since)
        } catch {
            guard isCurrent(generation, owner: owner) else { return .discarded }
            return .failed(error)
        }
        guard isCurrent(generation, owner: owner) else { return .discarded }
        let ledger = HealthLedger(queriedAtMs: nowMs, runs: HealthImportPlan.classify(runs, known: known()))
        let next = Stored(ownerId: owner, ledger: ledger)
        stored = next
        save(next)
        return .updated(ledger)
    }

    private func isCurrent(_ generation: Int, owner: String?) -> Bool {
        !Task.isCancelled && generation == self.generation && owner == ownerId && isLive
    }

    // MARK: Ledger file

    private static func load(from folder: URL) -> Stored? {
        guard let data = try? Data(contentsOf: folder.appendingPathComponent(fileName)) else { return nil }
        return try? JSONDecoder().decode(Stored.self, from: data)
    }

    private func save(_ stored: Stored) {
        guard let folder, let data = try? JSONEncoder().encode(stored) else { return }
        try? data.write(to: folder.appendingPathComponent(Self.fileName), options: Self.writeOptions)
    }

    private func deleteFile() {
        guard let folder else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(Self.fileName))
    }

    /// An atomic write. On the phone the file also has complete file protection.
    private static var writeOptions: Data.WritingOptions {
        #if os(iOS) || os(watchOS)
        [.atomic, .completeFileProtection]
        #else
        [.atomic]
        #endif
    }
}
