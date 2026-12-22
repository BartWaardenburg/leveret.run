import LeveretCore
import SwiftUI
import UIKit

/// The Home Screen widgets and the Live Activity of the phone.
///
/// Each change of the store schedules a snapshot write for the widgets and runs the Live Activity plan.
/// When the scene goes to the background, the snapshot is written at once, so a write that failed gets a second try.
@MainActor
final class PhoneSystemSurfaces {
    private let publisher: SharedSnapshotPublisher
    private let activities = SyncActivityController()
    #if DEBUG
    private var simulatedSync: Task<Void, Never>?
    #endif

    init(publisher: SharedSnapshotPublisher = SharedSnapshotPublisher()) {
        self.publisher = publisher
    }

    /// Called after each change of a value that the widgets or the Live Activity show.
    func modelChanged(_ model: LeveretPhoneModel) {
        publisher.schedule(model)
        applyActivityPlan(model, isForeground: UIApplication.shared.applicationState == .active)
        #if DEBUG
        startSimulatedSyncIfAsked(model)
        #endif
    }

    /// Called at a sign-out and before the data of another account loads.
    func accountWillChange() {
        publisher.clear()
    }

    /// Called when the scene becomes active or goes to the background.
    func scenePhaseChanged(_ phase: ScenePhase, model: LeveretPhoneModel) {
        switch phase {
        case .active:
            applyActivityPlan(model, isForeground: true)
        case .background:
            publisher.publishNow(model)
            applyActivityPlan(model, isForeground: false)
        case .inactive:
            break
        @unknown default:
            break
        }
    }

    private func applyActivityPlan(_ model: LeveretPhoneModel, isForeground: Bool) {
        activities.apply(relay: model.relay, isForeground: isForeground, unit: model.settings.distanceUnit)
    }

    #if DEBUG
    /// With the launch argument `-LeveretSimulateSync YES`, sends a relay through `model.setRelay`
    /// from 0 to 100 percent in 20 seconds, then `stored`. It runs one time for each launch.
    private func startSimulatedSyncIfAsked(_ model: LeveretPhoneModel) {
        guard simulatedSync == nil, UserDefaults.standard.bool(forKey: "LeveretSimulateSync") else { return }
        simulatedSync = Task { [weak model] in
            var progress = RecordingRelayProgress(
                runId: "simulated-sync",
                title: "5 x 4 min threshold",
                routeName: "Amstel Loop",
                deviceLabel: "Watch Ultra",
                distanceM: 10_420,
                durationSec: 2_880,
                phase: .transferring,
                transferFraction: 0
            )
            // 32 ticks of 500 ms move the file, 8 ticks upload it: 20 seconds in total.
            for tick in 0...40 {
                guard let model, !Task.isCancelled else { return }
                if tick <= 32 {
                    progress.transferFraction = Double(tick) / 32
                } else if tick < 40 {
                    progress = progress.moved(to: .uploading)
                } else {
                    progress = progress.moved(to: .stored)
                }
                model.setRelay(progress)
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
    }
    #endif
}
