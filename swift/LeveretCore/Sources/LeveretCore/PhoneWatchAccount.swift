import Foundation

/// The account that the phone names to its watch.
///
/// The watch removes the prepared runs and the routes of its account when the phone reports another account or none.
/// So the phone reports no account only when it is sure of that, and never while it still reads its stored session.
public enum PhoneWatchAccount: Hashable, Sendable {
    case signedIn(userId: String)
    case signedOut
    /// The phone cannot tell yet. It sends nothing.
    case unknown

    /// - Parameters:
    ///   - userId: The account of the running session, or `nil` without a session or before the server named the account.
    ///   - hasStoredServer: `true` when the phone has a stored server address. A sign-out removes the address.
    ///   - canReadStorage: `false` while the iPhone is locked. A stored address can then read as absent.
    public init(userId: String?, hasStoredServer: Bool, canReadStorage: Bool) {
        if let userId, !userId.isEmpty {
            self = .signedIn(userId: userId)
        } else {
            self = !hasStoredServer && canReadStorage ? .signedOut : .unknown
        }
    }
}

extension WatchLinkContext {
    /// The context of a phone without an account. Its fixed time makes each copy equal, so the phone sends it one time.
    public static let signedOut = WatchLinkContext(
        accountId: "", generatedAtMs: 0, preparedRunsJSON: nil,
        settings: WatchAccountSettings(
            changeSeq: 0, distanceUnit: .km, powerDisplay: "watts", powerSmoothingSec: 3, autoPauseEasy: false, cpWatts: nil
        )
    )
}

extension WatchLinkStatus {
    /// `true` when the watch keeps a route file for `accountId`.
    ///
    /// The watch drops a route file until it has the prepared runs of the account. A file and a context can arrive in
    /// any order, so the phone waits for a status with prepared runs before it sends a route.
    public func acceptsRoutes(of accountId: String?) -> Bool {
        ownerId != nil && ownerId == accountId && heldGeneratedAtMs != nil
    }
}
