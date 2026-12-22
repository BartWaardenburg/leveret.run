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
@MainActor
final class PhoneHealthLink {
    /// The ledger file with the account that it belongs to.
    private struct StoredLedger: Codable {
        var ownerId: String?
        var ledger: HealthLedger
    }

    private let source: any HealthWorkoutSource
    private weak var model: LeveretPhoneModel?
    private var stored: StoredLedger?
    /// `true` after a request failed because the build has no Apple Health.
    private var unavailableInBuild = false

    init(source: (any HealthWorkoutSource)? = nil) {
        self.source = source ?? HKHealthWorkoutSource()
    }

    func start(model: LeveretPhoneModel) {
        self.model = model
        stored = Self.loadLedger()
    }

    func sceneBecameActive() async {
        await updateAccess()
        await query(force: false)
    }

    /// Deletes the ledger after a sign-out, in the demo, and for another account.
    func sessionChanged() {
        guard let model else { return }
        let owner = model.mode == .live ? model.session?.userId : nil
        if model.mode == .demo || (stored != nil && owner != nil && stored?.ownerId != owner) {
            stored = nil
            Self.deleteLedger()
        }
        publish { $0.ledger = self.stored?.ledger }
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
        guard !(await source.shouldRequestAccess(writeWorkouts: true)) else { return }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        guard force || HealthImportPlan.isQueryDue(lastQueryMs: stored?.ledger.queriedAtMs, nowMs: nowMs) else { return }
        publish { $0.isQuerying = true }
        let since = Date().addingTimeInterval(-Double(HealthImportPlan.lookbackDays) * 86_400)
        let runs: [HealthSourceRun]
        do {
            runs = try await source.runningWorkouts(since: since)
        } catch {
            publish {
                $0.isQuerying = false
                $0.message = "Apple Health did not answer."
            }
            return
        }
        let ledger = HealthLedger(queriedAtMs: nowMs, runs: HealthImportPlan.classify(runs, known: model.knownRuns))
        let next = StoredLedger(ownerId: model.session?.userId, ledger: ledger)
        stored = next
        Self.saveLedger(next)
        publish {
            $0.isQuerying = false
            $0.ledger = ledger
            $0.message = nil
        }
        await updateAccess()
    }

    private func updateAccess() async {
        let available = source.isAvailable && !unavailableInBuild
        let wouldShowSheet = available ? await source.shouldRequestAccess(writeWorkouts: true) : false
        let access = HealthImportPlan.accessState(
            isAvailable: available, wouldShowSheet: wouldShowSheet, workoutCount: stored?.ledger.runs.count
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

    // MARK: Ledger file

    private static func folder() -> URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("health", isDirectory: true)
    }

    private static func loadLedger() -> StoredLedger? {
        guard let url = folder()?.appendingPathComponent("ledger.json"), let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(StoredLedger.self, from: data)
    }

    private static func saveLedger(_ ledger: StoredLedger) {
        guard var folder = folder(), let data = try? JSONEncoder().encode(ledger) else { return }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            try data.write(to: folder.appendingPathComponent("ledger.json"), options: [.atomic, .completeFileProtection])
        } catch {
            return
        }
    }

    private static func deleteLedger() {
        guard let folder = folder() else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent("ledger.json"))
    }
}
