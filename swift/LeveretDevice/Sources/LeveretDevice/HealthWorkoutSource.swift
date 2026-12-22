import Foundation
import LeveretCore

/// A failure of an Apple Health request.
public enum HealthAccessError: Error, Equatable, Sendable {
    /// The device or the build has no Apple Health.
    case notAvailable
    case failed(String)
}

/// The running workouts of Apple Health, behind a protocol so tests can use a fake.
public protocol HealthWorkoutSource: Sendable {
    var isAvailable: Bool { get }
    /// `true` when the system would show the access sheet.
    func shouldRequestAccess(writeWorkouts: Bool) async -> Bool
    func requestAccess(writeWorkouts: Bool) async throws(HealthAccessError)
    /// The share state of the workout type. Apple Health does not tell an application about a refused read.
    func canWriteWorkouts() -> Bool
    /// The running workouts that started after `since`, newest first.
    func runningWorkouts(since: Date) async throws(HealthAccessError) -> [HealthSourceRun]
}

/// A source with fixed answers, for tests and previews.
public final class FakeHealthWorkoutSource: HealthWorkoutSource, @unchecked Sendable {
    private let lock = NSLock()
    private var available: Bool
    private var asked = false
    private var grantsRead: Bool
    private var grantsWrite: Bool
    private var workouts: [HealthSourceRun]

    /// - Parameters:
    ///   - grantsRead: `false` makes the query give no workout after the request, as Apple Health does after a refusal.
    public init(isAvailable: Bool = true, grantsRead: Bool = true, grantsWrite: Bool = true, workouts: [HealthSourceRun] = []) {
        available = isAvailable
        self.grantsRead = grantsRead
        self.grantsWrite = grantsWrite
        self.workouts = workouts
    }

    public var isAvailable: Bool { lock.withLock { available } }

    public func shouldRequestAccess(writeWorkouts: Bool) async -> Bool {
        lock.withLock { available && !asked }
    }

    public func requestAccess(writeWorkouts: Bool) async throws(HealthAccessError) {
        let isAvailable = lock.withLock {
            if available { asked = true }
            return available
        }
        guard isAvailable else { throw .notAvailable }
    }

    public func canWriteWorkouts() -> Bool {
        lock.withLock { asked && grantsWrite }
    }

    public func runningWorkouts(since: Date) async throws(HealthAccessError) -> [HealthSourceRun] {
        let result: [HealthSourceRun]? = lock.withLock {
            guard available else { return nil }
            guard asked, grantsRead else { return [] }
            let sinceMs = Int64(since.timeIntervalSince1970 * 1000)
            return workouts.filter { $0.startedAtMs >= sinceMs }.sorted { $0.startedAtMs > $1.startedAtMs }
        }
        guard let result else { throw .notAvailable }
        return result
    }
}
