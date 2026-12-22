import Foundation

/// The session of the phone, as one Keychain item stores it.
///
/// The item holds the JSON of this value. An older build stored the bare token, so a stored value that
/// is not this JSON reads as a manual session with that token.
public struct StoredSession: Codable, Equatable, Sendable {
    /// How the runner signed in.
    public enum Method: String, Codable, Sendable {
        /// With a passkey of the relying party.
        case passkey
        /// With a server address and a pasted token.
        case manual
    }

    public var token: String
    /// The account of the session, or `nil` before `GET /auth/session` answered.
    public var userId: String?
    /// The device identifier of the session on the server, or `nil` before `GET /auth/session` answered.
    public var deviceId: String?
    /// The end of the session in milliseconds since 1970, or `nil` when the phone does not know it.
    public var expiresAtMs: Int64?
    public var method: Method

    public init(token: String, userId: String? = nil, deviceId: String? = nil, expiresAtMs: Int64? = nil, method: Method) {
        self.token = token
        self.userId = userId
        self.deviceId = deviceId
        self.expiresAtMs = expiresAtMs
        self.method = method
    }

    /// The bytes for the Keychain item.
    public func encoded() -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(self)) ?? Data()
    }

    /// Reads a Keychain item. JSON of this type gives that session. Other text gives a manual session
    /// with the text as its token. Empty data or empty text gives `nil`.
    public static func decode(_ data: Data) -> StoredSession? {
        if let session = try? JSONDecoder().decode(StoredSession.self, from: data) {
            return session.token.isEmpty ? nil : session
        }
        guard let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty, !text.hasPrefix("{")
        else { return nil }
        return StoredSession(token: text, method: .manual)
    }

    /// A copy with the account and the device of `GET /auth/session`.
    public func identified(userId: String, deviceId: String, expiresAtMs: Int64?) -> StoredSession {
        var copy = self
        copy.userId = userId
        copy.deviceId = deviceId
        if let expiresAtMs { copy.expiresAtMs = expiresAtMs }
        return copy
    }
}
