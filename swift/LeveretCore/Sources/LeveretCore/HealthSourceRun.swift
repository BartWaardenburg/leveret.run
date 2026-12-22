import Foundation

/// One running workout of Apple Health as a source run.
///
/// The value stays on this iPhone: it is not in the shared snapshot, not in the phone cache and not in a
/// WatchConnectivity message.
public struct HealthSourceRun: Codable, Hashable, Sendable, Identifiable {
    /// The UUID of the workout in Apple Health.
    public var uuid: String
    /// The bundle identifier of the application that wrote the workout.
    public var sourceBundleId: String
    /// The name of the application that wrote the workout.
    public var sourceName: String
    public var startedAtMs: Int64
    public var durationSec: Double
    public var distanceM: Double?
    public var averagePowerW: Double?
    public var averageHeartRateBpm: Double?
    public var hasRoute: Bool

    public init(
        uuid: String,
        sourceBundleId: String,
        sourceName: String,
        startedAtMs: Int64,
        durationSec: Double,
        distanceM: Double? = nil,
        averagePowerW: Double? = nil,
        averageHeartRateBpm: Double? = nil,
        hasRoute: Bool = false
    ) {
        self.uuid = uuid
        self.sourceBundleId = sourceBundleId
        self.sourceName = sourceName
        self.startedAtMs = startedAtMs
        self.durationSec = durationSec
        self.distanceM = distanceM
        self.averagePowerW = averagePowerW
        self.averageHeartRateBpm = averageHeartRateBpm
        self.hasRoute = hasRoute
    }

    public var id: String { uuid }

    /// `healthkit:<bundle identifier>:<UUID>`, the source identifier of ADR 0008.
    public var sourceId: String { "healthkit:\(sourceBundleId):\(uuid)" }

    /// The window of the run for ``RunDuplicate``.
    public var window: RunTimeWindow {
        RunTimeWindow(sourceId: sourceId, startedAtMs: startedAtMs, durationSec: durationSec)
    }
}
