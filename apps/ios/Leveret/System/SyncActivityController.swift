import ActivityKit
import Foundation
import LeveretCore
import OSLog

/// Runs the decisions of ``SyncActivityPlan`` with ActivityKit: one Live Activity for the watch recording
/// that moves through this iPhone.
///
/// The activity starts only while Leveret is in the foreground. Updates and the end also work in the background.
/// The controller registers no push token.
///
/// `Activity` is not `Sendable`, so the controller keeps only the identifier of the activity. Each update and
/// each end looks up the activity by its identifier inside one nonisolated call.
///
/// Each start, update and end goes into one serial queue. A call reads ``activityId`` when it runs, not when the
/// plan decides it. So a fast restart cannot update or end the wrong activity, and two activities never run.
@MainActor
final class SyncActivityController {
    private typealias SyncActivity = Activity<LeveretSyncAttributes>
    private typealias SyncContent = ActivityContent<LeveretSyncAttributes.ContentState>

    private let logger = Logger(subsystem: "run.leveret.app", category: "live-activity")
    /// The identifier of the running activity, or `nil`. Only the queued calls write it after adoption.
    private var activityId: String?
    /// The state that the plan sees. It changes when the plan decides a step, before the queued call runs.
    private var current: SyncActivityPlan.Current?
    /// Counts the starts, so a start that fails clears ``current`` only when no later start replaced it.
    private var startCount = 0
    private var adoptedExisting = false
    /// The last queued ActivityKit call. Each call waits for the one before it, so the calls run in plan order.
    private var lastCall: Task<Void, Never>?

    /// Applies the plan to `relay`.
    ///
    /// - Parameters:
    ///   - isForeground: `true` when the scene of the phone is active.
    ///   - unit: the distance unit of the account, for the distance of the activity.
    func apply(relay: RecordingRelayProgress?, isForeground: Bool, unit: DistanceUnitChoice) {
        adoptExistingActivities(relay: relay)
        let steps = SyncActivityPlan.next(
            current: current,
            relay: relay,
            isForeground: isForeground,
            activitiesEnabled: ActivityAuthorizationInfo().areActivitiesEnabled,
            now: Date()
        )
        for step in steps {
            run(step, unit: unit)
        }
    }

    /// At the first call after launch, keeps the activity of the current relay and ends each other activity of this type.
    private func adoptExistingActivities(relay: RecordingRelayProgress?) {
        guard !adoptedExisting else { return }
        adoptedExisting = true
        for existing in SyncActivity.activities {
            let state = existing.content.state
            if let relay, existing.attributes.runId == relay.runId, activityId == nil {
                activityId = existing.id
                current = SyncActivityPlan.Current(
                    runId: relay.runId,
                    content: SyncActivityPlan.Content(phase: state.phase, fraction: state.fraction)
                )
            } else {
                let id = existing.id
                let final = SyncContent(state: state, staleDate: nil)
                enqueue { await Self.end(id: id, content: final, policy: .immediate) }
            }
        }
    }

    private func run(_ step: SyncActivityPlan.Step, unit: DistanceUnitChoice) {
        switch step {
        case let .start(relay, content, staleDate):
            let attributes = LeveretSyncAttributes(
                runId: relay.runId,
                title: relay.title,
                routeName: relay.routeName,
                deviceLabel: relay.deviceLabel,
                distanceM: relay.distanceM,
                durationSec: relay.durationSec,
                distanceUnit: unit
            )
            let first = SyncContent(state: Self.state(content), staleDate: staleDate)
            current = SyncActivityPlan.Current(runId: relay.runId, content: content)
            startCount += 1
            let start = startCount
            enqueue { [weak self] in self?.start(attributes: attributes, content: first, startNumber: start) }
        case let .update(content, staleDate):
            current?.content = content
            let next = SyncContent(state: Self.state(content), staleDate: staleDate)
            enqueue { [weak self] in
                guard let id = self?.activityId else { return }
                await Self.update(id: id, content: next)
            }
        case let .end(content, dismissal):
            current = nil
            let policy: ActivityUIDismissalPolicy = switch dismissal {
            case .immediate: .immediate
            case let .at(date): .after(date)
            }
            let final = SyncContent(state: Self.state(content), staleDate: nil)
            enqueue { [weak self] in
                guard let self, let id = activityId else { return }
                activityId = nil
                await Self.end(id: id, content: final, policy: policy)
            }
        }
    }

    /// Requests the activity. Runs from the queue, after each call that the plan decided before it.
    private func start(attributes: LeveretSyncAttributes, content: SyncContent, startNumber: Int) {
        do {
            let activity = try SyncActivity.request(attributes: attributes, content: content, pushType: nil)
            activityId = activity.id
        } catch {
            activityId = nil
            if startNumber == startCount { current = nil }
            logger.error("The sync Live Activity did not start: \(String(describing: error), privacy: .public)")
        }
    }

    private func enqueue(_ call: @escaping @MainActor () async -> Void) {
        let previous = lastCall
        lastCall = Task {
            await previous?.value
            await call()
        }
    }

    private nonisolated static func update(id: String, content: SyncContent) async {
        guard let activity = SyncActivity.activities.first(where: { $0.id == id }) else { return }
        await activity.update(content)
    }

    private nonisolated static func end(id: String, content: SyncContent, policy: ActivityUIDismissalPolicy) async {
        guard let activity = SyncActivity.activities.first(where: { $0.id == id }) else { return }
        await activity.end(content, dismissalPolicy: policy)
    }

    private static func state(_ content: SyncActivityPlan.Content) -> LeveretSyncAttributes.ContentState {
        LeveretSyncAttributes.ContentState(phase: content.phase, fraction: content.fraction)
    }
}
