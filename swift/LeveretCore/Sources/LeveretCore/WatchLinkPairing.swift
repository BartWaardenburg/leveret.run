import Foundation

/// A credential handoff that the phone sent and for which the watch did not answer yet.
///
/// The phone keeps it in its cache. It holds no token.
public struct PendingWatchHandoff: Codable, Hashable, Sendable {
    public var handoffId: String
    /// The device identifier of the new watch session on the server.
    public var deviceId: String
    public var deviceLabel: String
    public var startedAtMs: Int64
    /// The end of the new watch session in milliseconds since 1970.
    public var expiresAtMs: Int64
    /// The device identifier of the watch session that this handoff renews, or `nil` for a new pairing.
    public var replacesDeviceId: String?
    /// `true` when the runner had unpaired the watch before the handoff started, or when the phone did not know.
    /// `nil` in a record of an older build.
    public var watchWasUnpaired: Bool?

    public init(
        handoffId: String, deviceId: String, deviceLabel: String, startedAtMs: Int64, expiresAtMs: Int64,
        replacesDeviceId: String? = nil, watchWasUnpaired: Bool? = nil
    ) {
        self.handoffId = handoffId
        self.deviceId = deviceId
        self.deviceLabel = deviceLabel
        self.startedAtMs = startedAtMs
        self.expiresAtMs = expiresAtMs
        self.replacesDeviceId = replacesDeviceId
        self.watchWasUnpaired = watchWasUnpaired
    }
}

/// The facts of the phone for the pairing decision.
public struct WatchPairingFacts: Hashable, Sendable {
    /// `true` when the phone shows the account of a server, not the demo.
    public var isLive: Bool
    /// The account of the phone session, or `nil` when the phone does not know it.
    public var phoneUserId: String?
    public var isActivated: Bool
    /// `true` when a watch with Leveret is paired with this iPhone.
    public var hasCounterpart: Bool
    /// The last status of the watch, or `nil` before the first status.
    public var status: WatchLinkStatus?
    /// The end of the pairing that the phone knows, or `nil` when the phone has no paired watch.
    public var pairedWatchExpiresAtMs: Int64?
    /// `true` after the runner ended a pairing, until the next pairing.
    public var autoPairDeclined: Bool
    public var hasPendingHandoff: Bool
    public var nowMs: Int64

    public init(
        isLive: Bool, phoneUserId: String?, isActivated: Bool, hasCounterpart: Bool, status: WatchLinkStatus?,
        pairedWatchExpiresAtMs: Int64?, autoPairDeclined: Bool, hasPendingHandoff: Bool, nowMs: Int64
    ) {
        self.isLive = isLive
        self.phoneUserId = phoneUserId
        self.isActivated = isActivated
        self.hasCounterpart = hasCounterpart
        self.status = status
        self.pairedWatchExpiresAtMs = pairedWatchExpiresAtMs
        self.autoPairDeclined = autoPairDeclined
        self.hasPendingHandoff = hasPendingHandoff
        self.nowMs = nowMs
    }
}

/// The result of a read of one stored secret.
public enum StoredSecret: Hashable, Sendable {
    case value(String)
    /// The store has no such item.
    case absent
    /// The store does not answer now, for example before the first unlock. The item can still exist.
    case unavailable
}

/// The pairing that the watch finds in its own storage at a launch.
public enum StoredWatchPairing: Hashable, Sendable {
    case paired(owner: String)
    /// The session of the account ended. The recordings of `owner` wait on the watch for a pairing with that account.
    case sessionEnded(owner: String)
    case unpaired
    /// The store does not answer now. The watch changes nothing and reads again later.
    case unavailable

    /// A token without its account comes from an older build. The watch must pair again.
    public init(hasToken: Bool, owner: String?) {
        guard let owner, !owner.isEmpty else {
            self = .unpaired
            return
        }
        self = hasToken ? .paired(owner: owner) : .sessionEnded(owner: owner)
    }

    /// Reads the pairing from two stored secrets. An unavailable secret keeps the pairing unavailable.
    public init(token: StoredSecret, owner: StoredSecret) {
        switch (token, owner) {
        case (.unavailable, _), (_, .unavailable):
            self = .unavailable
        case let (.value, .value(ownerValue)):
            self.init(hasToken: true, owner: ownerValue)
        case let (.absent, .value(ownerValue)):
            self.init(hasToken: false, owner: ownerValue)
        case (.value, .absent):
            self.init(hasToken: true, owner: nil)
        case (.absent, .absent):
            self.init(hasToken: false, owner: nil)
        }
    }
}

/// What the phone does about the pairing of its own watch.
public enum WatchPairingDecision: Hashable, Sendable {
    case none
    /// Pair the unpaired watch with the account of the phone.
    case pair
    /// Renew the pairing that ends within 7 days.
    case renew
}

/// The decisions of the credential handoff: the phone pairs its own watch without a code.
///
/// The phone plays both roles of the three watch endpoints: it asks for a code, claims it with its
/// own session, and polls for the watch token. Then it sends the token to the watch in a queued message.
public enum WatchPairingPlan {
    /// A pairing that ends within this time gets a renewal.
    public static let renewalWindowMs: Int64 = 7 * 24 * 60 * 60 * 1000
    /// A handoff without an answer after this time gets revoked.
    public static let handoffTimeoutMs: Int64 = 15 * 60 * 1000

    /// The largest difference between the clocks of the phone and the server that the end of a pairing allows.
    static let clockToleranceMs: Int64 = 5 * 60 * 1000

    /// `true` when a pairing with this end is over. An end that the phone does not know gives `false`.
    public static func hasEnded(expiresAtMs: Int64?, nowMs: Int64) -> Bool {
        expiresAtMs.map { $0 - nowMs <= clockToleranceMs } ?? false
    }

    /// The automatic decision. The phone pairs only a watch that asks for a credential. After the runner ended a
    /// pairing, the phone gives no credential by itself, also not as a renewal: the last status can be of the
    /// watch that the runner revoked.
    public static func decide(_ facts: WatchPairingFacts) -> WatchPairingDecision {
        guard canHandOff(facts), !facts.autoPairDeclined, let status = facts.status, let userId = facts.phoneUserId else { return .none }
        guard let expiresAtMs = facts.pairedWatchExpiresAtMs else { return status.needsCredential ? .pair : .none }
        guard status.ownerId == userId, !status.needsCredential else { return .none }
        return expiresAtMs - facts.nowMs < renewalWindowMs ? .renew : .none
    }

    /// `true` when the runner can start a handoff with the button: live, signed in and with a reachable pairing.
    public static func canHandOff(_ facts: WatchPairingFacts) -> Bool {
        guard facts.isLive, let userId = facts.phoneUserId, !userId.isEmpty else { return false }
        return facts.isActivated && facts.hasCounterpart && !facts.hasPendingHandoff
    }

    /// `true` when the runner unpaired the watch on the watch after the start of a handoff, so its credential must not arrive.
    ///
    /// The runner can also pair an unpaired watch with the button. That watch keeps its status until it has the credential.
    public static func isWithdrawn(by status: WatchLinkStatus?, watchWasUnpaired: Bool) -> Bool {
        status?.isUnpairedByRunner == true && !watchWasUnpaired
    }

    /// `true` when the watch did not answer `pending` within 15 minutes.
    public static func isStale(_ pending: PendingWatchHandoff, nowMs: Int64) -> Bool {
        nowMs - pending.startedAtMs > handoffTimeoutMs || nowMs < pending.startedAtMs
    }

    /// What the phone does with an answer of the watch.
    public enum ResultAction: Hashable, Sendable {
        /// Store the pairing, write the sync log entry and remove the pending handoff. Revoke the
        /// replaced session of a renewal.
        case adopt(revokeReplaced: String?)
        /// Revoke the new session, remove the pending handoff and show the reason.
        case revoke(deviceId: String, reason: String)
        /// The answer is for another handoff. Do nothing.
        case ignore
    }

    /// The action for the answer `result` to `pending`.
    public static func action(for result: WatchCredentialResult, pending: PendingWatchHandoff?) -> ResultAction {
        guard let pending, pending.handoffId == result.handoffId else { return .ignore }
        switch result.outcome {
        case .accepted: return .adopt(revokeReplaced: pending.replacesDeviceId)
        default: return .revoke(deviceId: pending.deviceId, reason: result.outcome.message)
        }
    }

    // MARK: Watch

    /// The checks of the watch for a received credential, in order. `nil` means: store the credential.
    ///
    /// - Parameters:
    ///   - buildServer: the API address of the watch build, or `nil` when the build has none.
    ///   - ownerId: the account of the stored watch token, or `nil` without a pairing.
    ///   - unpairedAtMs: the time of the last unpairing on the watch, or `nil`. A credential can arrive long after the
    ///     phone sent it, and one from before the unpairing would pair the watch again.
    public static func check(
        _ handoff: WatchCredentialHandoff,
        buildServer: String?,
        ownerId: String?,
        unpairedAtMs: Int64? = nil,
        nowMs: Int64
    ) -> WatchCredentialResult.Outcome? {
        if let buildServer, !sameServer(buildServer, handoff.apiBaseURL) { return .serverMismatch }
        guard isHTTPAddress(handoff.apiBaseURL) else { return .serverMismatch }
        guard handoff.expiresAtMs > nowMs else { return .expired }
        if let ownerId, ownerId != handoff.userId { return .ownerMismatch }
        if let unpairedAtMs, let startedAtMs = handoff.startedAtMs, startedAtMs <= unpairedAtMs { return .unpaired }
        return nil
    }

    /// `true` when both texts name the same API address. Case of the scheme and host and a final `/` do not count.
    public static func sameServer(_ a: String, _ b: String) -> Bool {
        normalized(a) == normalized(b)
    }

    private static func normalized(_ text: String) -> String {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        while value.hasSuffix("/") { value.removeLast() }
        guard let components = URLComponents(string: value) else { return value }
        let scheme = components.scheme?.lowercased() ?? ""
        let host = components.host?.lowercased() ?? ""
        let port = components.port.map { ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)\(components.path)"
    }

    private static func isHTTPAddress(_ text: String) -> Bool {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased() else { return false }
        return (scheme == "https" || scheme == "http") && url.host != nil
    }
}
