import Foundation
import LeveretCore
import OSLog
import WidgetKit

/// Builds the ``SharedSnapshot`` from the store and writes it to the App Group container for the widgets.
///
/// The publisher waits 300 ms after the last change, then writes one time. A run of changes that lasts longer
/// than 2 seconds, such as the progress of a relay, still gives a write every 2 seconds.
/// It is the only caller of `WidgetCenter.shared.reloadAllTimelines()`, and it calls it only when the stored values changed.
@MainActor
final class SharedSnapshotPublisher {
    private static let quietDelay: Duration = .milliseconds(300)
    private static let longestWait: TimeInterval = 2

    private let store: SharedSnapshotStore?
    private let logger = Logger(subsystem: "run.leveret.app", category: "widgets")
    private var pending: Task<Void, Never>?
    private var pendingSince: Date?
    /// `true` after a write failed, until a later write succeeds.
    private(set) var needsRetry = false

    init(store: SharedSnapshotStore? = SharedContainer.snapshotStore()) {
        self.store = store
        if store == nil {
            logger.notice("No App Group container: the widgets show Open Leveret.")
        }
    }

    /// Writes the snapshot of `model` 300 ms after the last call.
    func schedule(_ model: LeveretPhoneModel) {
        guard store != nil else { return }
        let now = Date()
        if pending != nil, let since = pendingSince, now.timeIntervalSince(since) >= Self.longestWait {
            return
        }
        pending?.cancel()
        if pendingSince == nil { pendingSince = now }
        pending = Task { [weak self, weak model] in
            try? await Task.sleep(for: Self.quietDelay)
            guard !Task.isCancelled, let self, let model else { return }
            self.publishNow(model)
        }
    }

    /// Writes the snapshot of `model` now and drops a scheduled write.
    func publishNow(_ model: LeveretPhoneModel) {
        pending?.cancel()
        pending = nil
        pendingSince = nil
        switch model.mode {
        // The snapshot of the last launch stays until the phone knows its session.
        case .starting: return
        // Without an account and without the demo there is no value to show.
        case .signedOut: return clear()
        case .demo, .live: break
        }
        guard let store else { return }
        do {
            let changed = try store.save(Self.snapshot(from: model, now: Date()))
            needsRetry = false
            if changed {
                WidgetCenter.shared.reloadAllTimelines()
            }
        } catch {
            needsRetry = true
            // The file can hold the values of another account, so the widgets show no snapshot instead of an old one.
            if (try? store.clear()) != nil { WidgetCenter.shared.reloadAllTimelines() }
            logger.error("The widget snapshot was not written: \(String(describing: error), privacy: .public)")
        }
    }

    /// Removes the snapshot now and drops a scheduled write, so no value of the earlier account stays on the Home Screen.
    func clear() {
        pending?.cancel()
        pending = nil
        pendingSince = nil
        guard let store else { return }
        do {
            try store.clear()
        } catch {
            needsRetry = true
            logger.error("The widget snapshot was not removed: \(String(describing: error), privacy: .public)")
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// Returns the snapshot of the values that the widgets show.
    ///
    /// The snapshot holds no token, no account identifier and no value from Apple Health.
    static func snapshot(from model: LeveretPhoneModel, now: Date) -> SharedSnapshot {
        let today = model.today
        let upcoming = model.upcomingRuns.prefix(7).map { run in
            SharedSnapshot.PlannedRun(
                id: run.id,
                name: run.name,
                date: run.date,
                family: run.family,
                plannedMeters: run.totals.distanceM,
                plannedSeconds: run.totals.seconds,
                steps: run.steps,
                onWatch: model.isOnWatch(run)
            )
        }
        let lastDay = model.fitnessSeries?.last
        let summary = model.weekSummary(containing: today)
        let week = PlanWeek.dates(weekContaining: today).first.map { monday in
            SharedSnapshot.Week(startDate: monday, doneKm: summary.doneKm, plannedKm: summary.plannedKm)
        }
        return SharedSnapshot(
            generatedAtMs: Int64((now.timeIntervalSince1970 * 1000).rounded()),
            source: model.mode == .demo ? .demo : .live,
            distanceUnit: model.settings.distanceUnit,
            fitness: SharedSnapshot.Fitness(
                cpWatts: model.shownCp?.watts,
                wPrimeJoules: model.settings.cpMode == .manual ? nil : model.cpFit?.wPrimeJoules,
                fitness: lastDay?.fitness,
                fatigue: lastDay?.fatigue,
                form: lastDay?.form,
                formDate: lastDay?.date,
                goal: model.prediction?.goal.map { SharedSnapshot.GoalPrediction(distanceM: $0.distanceM, seconds: $0.seconds) }
            ),
            upcoming: upcoming,
            week: week
        )
    }
}
