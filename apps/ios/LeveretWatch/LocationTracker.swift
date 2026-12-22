import CoreLocation
import Foundation
import Observation

/// The GPS lock for the pre-run checks and the position of each sample.
///
/// The tracker reads the live location updates for fitness. It has a lock when the last fix is
/// at most ``maximumAge`` seconds old and has an accuracy of ``lockAccuracyM`` meters or better.
@MainActor
@Observable
final class LocationTracker {
    /// The state of the GPS for the pill on the pre-run screen.
    enum Lock: Equatable {
        case off
        case searching
        case locked
        case denied
    }

    /// A fix older than this number of seconds is not used.
    static let maximumAge = 3.0
    /// The horizontal accuracy in meters that counts as a lock.
    static let lockAccuracyM = 20.0
    /// The horizontal accuracy in meters up to which a fix goes into the recording.
    static let recordAccuracyM = 50.0

    private(set) var lock: Lock = .off
    private(set) var last: CLLocation?

    private var session: CLServiceSession?
    private var task: Task<Void, Never>?

    /// Asks for the location permission when needed and starts the updates.
    func start() {
        guard task == nil else { return }
        lock = .searching
        session = CLServiceSession(authorization: .whenInUse)
        task = Task { [weak self] in
            do {
                for try await update in CLLocationUpdate.liveUpdates(.fitness) {
                    guard let self, !Task.isCancelled else { return }
                    self.receive(update)
                }
            } catch {
                self?.lock = .off
            }
        }
    }

    /// Stops the updates and forgets the last fix.
    func stop() {
        task?.cancel()
        task = nil
        session?.invalidate()
        session = nil
        last = nil
        lock = .off
    }

    /// The last fix when it is fresh at `now` and accurate enough for the recording, otherwise `nil`.
    func fix(at now: Date) -> CLLocation? {
        guard let last,
              now.timeIntervalSince(last.timestamp) <= Self.maximumAge,
              last.horizontalAccuracy >= 0,
              last.horizontalAccuracy <= Self.recordAccuracyM
        else { return nil }
        return last
    }

    /// The speed of the last fresh fix in meters per second, or `nil`.
    func speed(at now: Date) -> Double? {
        guard let location = fix(at: now), location.speedAccuracy >= 0, location.speed >= 0 else { return nil }
        return location.speed
    }

    /// The direction of the last fresh fix in degrees clockwise from north, or `nil` for a slow or an unsure direction.
    func course(at now: Date) -> Double? {
        guard let location = fix(at: now), location.speed >= 1, location.course >= 0,
              (0...30).contains(location.courseAccuracy)
        else { return nil }
        return location.course
    }

    private func receive(_ update: CLLocationUpdate) {
        if update.authorizationDenied || update.authorizationDeniedGlobally || update.authorizationRestricted {
            lock = .denied
            return
        }
        guard let location = update.location else {
            lock = .searching
            return
        }
        last = location
        let accurate = location.horizontalAccuracy >= 0 && location.horizontalAccuracy <= Self.lockAccuracyM
        lock = accurate ? .locked : .searching
    }
}
