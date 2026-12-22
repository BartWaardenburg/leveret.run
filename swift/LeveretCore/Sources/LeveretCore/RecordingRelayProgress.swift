import Foundation

/// The state of one watch recording on its way to the server, as this iPhone knows it.
public struct RecordingRelayProgress: Codable, Hashable, Sendable {
    /// The step of the recording on its way to the server.
    public enum Phase: String, Codable, Sendable {
        /// The file moves from the watch to this iPhone.
        case transferring
        /// The recording goes to the server.
        case uploading
        /// The server gave a receipt for the same run and SHA-256.
        case stored
        /// The transfer or the upload stopped. The recording stays on the watch.
        case failed
    }

    /// The share of the bar that the file transfer fills. The upload fills the rest.
    public static let transferShare = 0.8
    /// The share of the bar while the upload runs.
    public static let uploadingFraction = 0.9

    public var runId: String
    /// The name of the run, for example `5 x 4 min threshold`.
    public var title: String
    public var routeName: String?
    /// The short name of the watch, for example `Watch Ultra`.
    public var deviceLabel: String
    public var distanceM: Double
    public var durationSec: Double
    public var phase: Phase
    /// The share of the file on this iPhone, from 0 to 1.
    public var transferFraction: Double
    /// The share of the bar at the last phase before `failed`. The fraction of a failed relay keeps this value.
    public var lastFraction: Double

    public init(
        runId: String,
        title: String,
        routeName: String? = nil,
        deviceLabel: String,
        distanceM: Double,
        durationSec: Double,
        phase: Phase,
        transferFraction: Double,
        lastFraction: Double = 0
    ) {
        self.runId = runId
        self.title = title
        self.routeName = routeName
        self.deviceLabel = deviceLabel
        self.distanceM = distanceM
        self.durationSec = durationSec
        self.phase = phase
        self.transferFraction = transferFraction
        self.lastFraction = lastFraction
    }

    /// The share for the progress bar: the transfer is the first 80 percent, the upload is the rest.
    ///
    /// `transferring` gives 0.8 times the transfer share, `uploading` gives 0.9 and `stored` gives 1.
    /// `failed` keeps `lastFraction`, the bar value of the phase before the failure.
    public var fraction: Double {
        switch phase {
        case .transferring: Self.transferShare * Self.clamped(transferFraction)
        case .uploading: Self.uploadingFraction
        case .stored: 1
        case .failed: Self.clamped(lastFraction)
        }
    }

    /// Returns a copy in `phase`. A move to `failed` keeps the bar value of the current phase.
    public func moved(to phase: Phase) -> RecordingRelayProgress {
        var next = self
        if phase == .failed, self.phase != .failed { next.lastFraction = fraction }
        next.phase = phase
        return next
    }

    private static func clamped(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return min(max(value, 0), 1)
    }
}
