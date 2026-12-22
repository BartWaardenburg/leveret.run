import Foundation
import LeveretCore

/// The App Group container that the phone and the widget extension share.
enum SharedContainer {
    /// The snapshot store in the App Group container, or `nil` when the build has no App Group entitlement.
    static func snapshotStore() -> SharedSnapshotStore? {
        guard let directory = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedSnapshot.appGroup) else {
            return nil
        }
        return SharedSnapshotStore(directory: directory)
    }
}
