import Foundation

/// The sessions that the runner ended with `Unpair` and that the server did not end yet.
///
/// The unpairing works at once, also without a network. The token of the old session then stays here, apart from the
/// pairing, and serves only the logout. The watch removes it after the answer of the server.
public struct EndedWatchSessions: Codable, Hashable, Sendable {
    public struct Session: Codable, Hashable, Sendable {
        public let token: String
        /// The address of the server that gave the token.
        public let serverURL: URL
        /// The time of the unpairing in milliseconds since 1970.
        public let endedAtMs: Int64

        public init(token: String, serverURL: URL, endedAtMs: Int64) {
            self.token = token
            self.serverURL = serverURL
            self.endedAtMs = endedAtMs
        }
    }

    /// The life of a watch session without use. The server ends the session after it, so the token is worthless then.
    public static let lifeMs: Int64 = 90 * 24 * 60 * 60 * 1000

    public private(set) var sessions: [Session]

    public init(sessions: [Session] = []) {
        self.sessions = sessions
    }

    public var isEmpty: Bool { sessions.isEmpty }

    /// Adds the session that the runner ended.
    public mutating func add(_ session: Session) {
        guard !sessions.contains(where: { $0.token == session.token }) else { return }
        sessions.append(session)
    }

    /// Removes a session after the server ended it.
    public mutating func remove(token: String) {
        sessions.removeAll { $0.token == token }
    }

    /// Removes each session that is older than ``lifeMs``, or from the future after a change of the clock, and the
    /// session of `activeToken`. A logout must never end the pairing in use.
    public mutating func prune(nowMs: Int64, activeToken: String?) {
        sessions.removeAll { $0.token == activeToken || nowMs - $0.endedAtMs >= Self.lifeMs || $0.endedAtMs - nowMs >= Self.lifeMs }
    }
}
