import Foundation

/// One passkey sign-in or registration of the phone.
public struct AuthAttempt: Hashable, Sendable {
    public let id: UUID
    /// The session epoch of the phone when the attempt started.
    public let sessionEpoch: Int
}

/// Decides if the result of a passkey sign-in or registration can still become the session of the phone.
///
/// A result applies only when its attempt is the latest one, and the session of the phone did not change
/// after the attempt started. A sign-out, a demo load and another sign-in each change the session. The
/// phone checks the gate after each `await` of an attempt, and before it stores a credential.
public struct AuthAttemptGate: Sendable {
    /// The latest attempt that did not end, or `nil`.
    public private(set) var latest: AuthAttempt?

    public init() {}

    /// Starts an attempt. An earlier attempt is no longer current.
    public mutating func begin(sessionEpoch: Int) -> AuthAttempt {
        let attempt = AuthAttempt(id: UUID(), sessionEpoch: sessionEpoch)
        latest = attempt
        return attempt
    }

    /// `true` when `attempt` is the latest attempt and the session epoch did not change.
    public func isCurrent(_ attempt: AuthAttempt, sessionEpoch: Int) -> Bool {
        latest == attempt && attempt.sessionEpoch == sessionEpoch
    }

    /// Ends `attempt`. A later attempt stays current.
    public mutating func end(_ attempt: AuthAttempt) {
        if latest == attempt { latest = nil }
    }
}
