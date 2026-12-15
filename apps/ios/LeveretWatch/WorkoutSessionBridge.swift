import Foundation
import HealthKit

/// A value that the live workout builder or the workout session reports.
enum WorkoutUpdate: Sendable {
    /// The most recent heart rate in beats per minute.
    case heartRate(Double)
    /// The most recent running power of the watch in watts.
    case watchPower(Double)
    /// The session changed its state.
    case sessionState(HKWorkoutSessionState)
    /// The session failed.
    case failure(String)
}

/// The delegate of the workout session and the live builder.
///
/// HealthKit calls it on a queue of its own. It reads the numbers there and gives them to `report` as Sendable values.
final class WorkoutSessionBridge: NSObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate, Sendable {
    private static let beatsPerMinute = HKUnit.count().unitDivided(by: .minute())

    private let report: @Sendable (WorkoutUpdate) -> Void

    init(report: @escaping @Sendable (WorkoutUpdate) -> Void) {
        self.report = report
    }

    func workoutSession(
        _ workoutSession: HKWorkoutSession,
        didChangeTo toState: HKWorkoutSessionState,
        from fromState: HKWorkoutSessionState,
        date: Date
    ) {
        report(.sessionState(toState))
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: any Error) {
        report(.failure(error.localizedDescription))
    }

    func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

    func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf collectedTypes: Set<HKSampleType>) {
        for type in collectedTypes {
            guard let quantityType = type as? HKQuantityType,
                  let quantity = workoutBuilder.statistics(for: quantityType)?.mostRecentQuantity()
            else { continue }
            switch quantityType {
            case HKQuantityType(.heartRate):
                report(.heartRate(quantity.doubleValue(for: Self.beatsPerMinute)))
            case HKQuantityType(.runningPower):
                report(.watchPower(quantity.doubleValue(for: .watt())))
            default:
                break
            }
        }
    }
}
