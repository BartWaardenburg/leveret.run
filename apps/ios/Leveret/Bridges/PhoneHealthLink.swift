import Foundation
import LeveretCore
import LeveretDevice

/// The Apple Health access of the phone and the dry run of the import of ADR 0008.
///
/// The phone reads the running workouts of the last 90 days and classifies them against the runs of the
/// account. Nothing goes to the server: the API has no import request for a HealthKit workout yet.
/// The result stays in `<Application Support>/health/ledger.json`. The folder is excluded from the
/// backup, and the file has complete file protection. The ledger is not in the phone cache, not in the
/// App Group and not in a WatchConnectivity message.
///
/// Each session change cancels the running query. `HealthLedgerStore` drops the result of a query that
/// ends after a session change, so a sign-out never gets the ledger of the earlier account back.
@MainActor
final class PhoneHealthLink {
    private let source: any HealthWorkoutSource
    private let store: HealthLedgerStore
    private weak var model: LeveretPhoneModel?
    /// `true` after a request failed because the build has no Apple Health.
    private var unavailableInBuild = false
    private var queryTask: Task<Void, Never>?

    init(source: (any HealthWorkoutSource)? = nil) {
        let source = source ?? HKHealthWorkoutSource()
        self.source = source
        store = HealthLedgerStore(source: source, folder: Self.ledgerFolder)
    }

    func start(model: LeveretPhoneModel) {
        self.model = model
    }

    func sceneBecameActive() async {
        await updateAccess()
        await query(force: false)
    }

    /// Cancels the running query, and deletes the ledger after a sign-out, in the demo, and for another account.
    func sessionChanged() {
        guard let model else { return }
        queryTask?.cancel()
        queryTask = nil
        store.setSession(isLive: model.mode == .live, ownerId: model.session?.userId)
        publish {
            $0.isQuerying = false
            $0.ledger = self.ownLedger
        }
        Task { await sceneBecameActive() }
    }

    /// Asks for access to the running workouts. The system shows its sheet; then the phone queries.
    func requestAccess() async {
        do {
            try await source.requestAccess(writeWorkouts: true)
        } catch {
            switch error {
            case .notAvailable:
                unavailableInBuild = true
                publish { $0.message = "Apple Health is not available in this build." }
            case let .failed(text):
                publish { $0.message = text }
            }
            await updateAccess()
            return
        }
        publish { $0.message = nil }
        await updateAccess()
        await query(force: true)
    }

    /// Reads the running workouts and classifies them. Runs at most every 15 minutes unless `force`.
    ///
    /// The demo runs no query: its runs are not real.
    func query(force: Bool) async {
        guard let model, model.mode == .live, !unavailableInBuild, source.isAvailable, !model.health.isQuerying else { return }
        queryTask?.cancel()
        let task = Task { await self.runQuery(force: force) }
        queryTask = task
        await task.value
    }

    private func runQuery(force: Bool) async {
        let since = Date().addingTimeInterval(-Double(HealthImportPlan.lookbackDays) * 86_400)
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let outcome = await store.query(
            force: force,
            since: since,
            nowMs: nowMs,
            willQuery: { publish { $0.isQuerying = true } },
            known: { model?.knownRuns ?? [] }
        )
        switch outcome {
        case .discarded, .skipped:
            return
        case .failed:
            publish {
                $0.isQuerying = false
                $0.message = "Apple Health did not answer."
            }
        case let .updated(ledger):
            publish {
                $0.isQuerying = false
                $0.ledger = ledger
                $0.message = nil
            }
            await updateAccess()
        }
    }

    /// The stored ledger of the signed-in account, or `nil`.
    ///
    /// A ledger file without an owner can be from another account, because the file system can refuse its removal.
    private var ownLedger: HealthLedger? {
        guard let owner = model?.session?.userId, store.stored?.ownerId == owner else { return nil }
        return store.stored?.ledger
    }

    private func updateAccess() async {
        let available = source.isAvailable && !unavailableInBuild
        let wouldShowSheet = available ? await source.shouldRequestAccess(writeWorkouts: true) : false
        let access = HealthImportPlan.accessState(
            isAvailable: available, wouldShowSheet: wouldShowSheet, workoutCount: ownLedger?.runs.count
        )
        let canWrite = available && source.canWriteWorkouts()
        publish {
            $0.access = access
            $0.canWriteWorkouts = canWrite
        }
    }

    private func publish(_ change: (inout PhoneHealthState) -> Void) {
        guard let model else { return }
        var state = model.health
        change(&state)
        model.setHealth(state)
    }

    /// The folder of the ledger file, resolved one time per process. The ledger holds heart rate, so the
    /// folder must be excluded from the backup. When Application Support cannot be excluded, the ledger
    /// goes to `Library/Caches`, which the system never backs up.
    private static let ledgerFolder: URL? = {
        let manager = FileManager.default
        guard let support = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
              let caches = manager.urls(for: .cachesDirectory, in: .userDomainMask).first
        else { return nil }
        return BackupExcludedFolder.resolve(
            primary: support.appendingPathComponent("health", isDirectory: true),
            fallback: caches.appendingPathComponent("health", isDirectory: true)
        )
    }()
}
