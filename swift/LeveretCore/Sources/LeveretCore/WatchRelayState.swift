import Foundation

/// The state that the paired watch reports to this iPhone during one account session.
///
/// The state belongs to one session and one watch. A new session or a removed watch starts from `empty`,
/// so the widgets never show a recording or a cached run of an earlier account.
public struct WatchRelayState: Hashable, Sendable {
    /// The watch recording that moves through this iPhone, or `nil`.
    public var relay: RecordingRelayProgress?
    /// The prepared runs that the watch reported in its cache.
    public var heldRunIds: Set<String>

    public init(relay: RecordingRelayProgress? = nil, heldRunIds: Set<String> = []) {
        self.relay = relay
        self.heldRunIds = heldRunIds
    }

    /// The state with no recording and no cached runs.
    public static let empty = WatchRelayState()
}
