import ActivityKit
import Foundation
import LeveretCore

/// The Live Activity of one watch recording on its way to the server through this iPhone.
///
/// The phone starts the activity from a ``RecordingRelayProgress``. The widget extension draws it.
struct LeveretSyncAttributes: ActivityAttributes {
    /// The values of the activity that change during the relay.
    struct ContentState: Codable, Hashable, Sendable {
        var phase: RecordingRelayProgress.Phase
        /// The share for the bar, from 0 to 1.
        var fraction: Double
    }

    var runId: String
    var title: String
    var routeName: String?
    var deviceLabel: String
    var distanceM: Double
    var durationSec: Double
    var distanceUnit: DistanceUnitChoice
}
