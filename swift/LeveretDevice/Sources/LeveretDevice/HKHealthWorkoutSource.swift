#if os(iOS)
import Foundation
import HealthKit
import LeveretCore

/// The running workouts of `HKHealthStore`.
///
/// The phone reads workouts, distance, routes, heart rate and running power. The primer of the Apple Health
/// screen lists the same types. It asks to write workouts for the
/// watch, because the phone and its watch application share one authorization. The phone writes nothing.
public final class HKHealthWorkoutSource: HealthWorkoutSource, @unchecked Sendable {
    private let store = HKHealthStore()

    public init() {}

    public var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    public func shouldRequestAccess(writeWorkouts: Bool) async -> Bool {
        guard isAvailable else { return false }
        do {
            let status = try await store.statusForAuthorizationRequest(toShare: Self.shareTypes(writeWorkouts), read: Self.readTypes)
            return status != .unnecessary
        } catch {
            // A build without the HealthKit entitlement fails here. The request then gives the reason.
            return true
        }
    }

    public func requestAccess(writeWorkouts: Bool) async throws(HealthAccessError) {
        guard isAvailable else { throw .notAvailable }
        do {
            try await store.requestAuthorization(toShare: Self.shareTypes(writeWorkouts), read: Self.readTypes)
        } catch let error as HKError where error.code == .errorHealthDataUnavailable || error.code == .errorAuthorizationDenied {
            throw .notAvailable
        } catch {
            throw .failed(error.localizedDescription)
        }
    }

    public func canWriteWorkouts() -> Bool {
        isAvailable && store.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized
    }

    public func runningWorkouts(since: Date) async throws(HealthAccessError) -> [HealthSourceRun] {
        guard isAvailable else { throw .notAvailable }
        let running = HKQuery.predicateForWorkouts(with: .running)
        let recent = HKQuery.predicateForSamples(withStart: since, end: nil, options: .strictStartDate)
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [running, recent])
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.workout(predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .reverse)],
            limit: HealthImportPlan.queryLimit
        )
        let workouts: [HKWorkout]
        do {
            workouts = try await descriptor.result(for: store)
        } catch {
            throw .failed(error.localizedDescription)
        }
        var runs: [HealthSourceRun] = []
        for workout in workouts {
            runs.append(HealthSourceRun(
                uuid: workout.uuid.uuidString,
                sourceBundleId: workout.sourceRevision.source.bundleIdentifier,
                sourceName: workout.sourceRevision.source.name,
                startedAtMs: Int64(workout.startDate.timeIntervalSince1970 * 1000),
                durationSec: workout.duration,
                distanceM: workout.statistics(for: HKQuantityType(.distanceWalkingRunning))?.sumQuantity()?.doubleValue(for: .meter()),
                averagePowerW: workout.statistics(for: HKQuantityType(.runningPower))?.averageQuantity()?.doubleValue(for: .watt()),
                averageHeartRateBpm: workout.statistics(for: HKQuantityType(.heartRate))?.averageQuantity()?
                    .doubleValue(for: HKUnit.count().unitDivided(by: .minute())),
                hasRoute: await hasRoute(workout)
            ))
        }
        return runs
    }

    private func hasRoute(_ workout: HKWorkout) async -> Bool {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.sample(type: HKSeriesType.workoutRoute(), predicate: HKQuery.predicateForObjects(from: workout))],
            sortDescriptors: [],
            limit: 1
        )
        let routes = try? await descriptor.result(for: store)
        return !(routes ?? []).isEmpty
    }

    private static let readTypes: Set<HKObjectType> = [
        HKObjectType.workoutType(),
        HKSeriesType.workoutRoute(),
        HKQuantityType(.heartRate),
        HKQuantityType(.runningPower),
        HKQuantityType(.distanceWalkingRunning),
    ]

    private static func shareTypes(_ writeWorkouts: Bool) -> Set<HKSampleType> {
        writeWorkouts ? [HKObjectType.workoutType()] : []
    }
}
#endif
