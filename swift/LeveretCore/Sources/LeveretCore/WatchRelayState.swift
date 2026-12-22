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
    /// The hashes of the route files that the watch reported.
    public var routeHashes: Set<String>

    public init(relay: RecordingRelayProgress? = nil, heldRunIds: Set<String> = [], routeHashes: Set<String> = []) {
        self.relay = relay
        self.heldRunIds = heldRunIds
        self.routeHashes = routeHashes
    }

    /// Takes the receipt of a status. The status of a watch of another account, or without an account, counts as no receipt.
    ///
    /// A watch build that reads only `GET /runs/next` reports no `preparedRunSetIds`. Its `heldRunIds` have the same form.
    public mutating func report(_ status: WatchLinkStatus, accountId: String?) {
        let isOwn = status.ownerId != nil && status.ownerId == accountId
        heldRunIds = isOwn ? Set(status.preparedRunSetIds ?? status.heldRunIds) : []
        routeHashes = isOwn ? Set(status.routeHashes ?? []) : []
    }

    /// `true` when the watch reported this revision of the run. After an edit, the watch holds an older revision.
    public func holds(_ run: ScheduledRun) -> Bool {
        heldRunIds.contains(run.preparedRunId)
    }

    /// `true` when the watch reported the route file of the prepared run. `hashes` are the route hashes by prepared run.
    public func holdsRoute(of run: ScheduledRun, hashes: [String: String]) -> Bool {
        hashes[run.preparedRunId].map(routeHashes.contains) ?? false
    }

    /// The state with no recording, no cached runs and no routes.
    public static let empty = WatchRelayState()
}
