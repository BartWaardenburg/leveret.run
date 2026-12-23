import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The session that a passkey sign-in or registration gives.
public struct AuthSession: Codable, Hashable, Sendable {
    public var userId: String
    public var deviceId: String
    public var sessionToken: String
    /// The end of the session in milliseconds since 1970.
    public var expiresAt: Int64

    public init(userId: String, deviceId: String, sessionToken: String, expiresAt: Int64) {
        self.userId = userId
        self.deviceId = deviceId
        self.sessionToken = sessionToken
        self.expiresAt = expiresAt
    }
}

/// The answer of `GET /auth/session`.
public struct SessionInfo: Codable, Hashable, Sendable {
    public var userId: String
    public var deviceId: String
    public var expiresAt: Int64

    public init(userId: String, deviceId: String, expiresAt: Int64) {
        self.userId = userId
        self.deviceId = deviceId
        self.expiresAt = expiresAt
    }
}

/// A failure of an auth request.
public enum PasskeyServiceError: Error, Hashable, Sendable {
    /// The server refused the passkey or the session.
    case unauthorized
    /// The server refused the request as invalid.
    case rejected(String)
    case rateLimited
    /// The server or the network failed.
    case unavailable(String)
}

/// Sends one HTTP request and gives the body and the status.
public protocol HTTPSending: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, Int)
}

/// A sender on a `URLSession` without cookies: the phone uses the bearer token only.
public struct CookielessSender: HTTPSending {
    private let session: URLSession

    public init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        session = URLSession(configuration: configuration)
    }

    public func send(_ request: URLRequest) async throws -> (Data, Int) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw TransportError.notHTTP }
        return (data, http.statusCode)
    }
}

/// The passkey requests, the session check, the sign-out and the watch code of the phone.
///
/// The option documents stay raw `Data`: `PasskeyWire` in `LeveretCore` reads them. The generated client
/// types the WebAuthn options as an open object, so this service sends JSON itself.
public struct PasskeyService: Sendable {
    private let baseURL: URL
    private let sender: any HTTPSending

    public init(baseURL: URL, sender: any HTTPSending = CookielessSender()) {
        self.baseURL = baseURL
        self.sender = sender
    }

    /// `POST /auth/passkey/login/options` with no body. Returns `{ challengeId, options }` as sent.
    public func loginOptions() async throws(PasskeyServiceError) -> Data {
        try await send("POST", "/auth/passkey/login/options", body: Data("{}".utf8))
    }

    /// `POST /auth/passkey/login/verify` with the body of `PasskeyWire.loginBody`.
    public func loginVerify(body: Data) async throws(PasskeyServiceError) -> AuthSession {
        try decode(await send("POST", "/auth/passkey/login/verify", body: body))
    }

    /// `POST /auth/passkey/check/options` in the session of `token`. Returns `{ challengeId, options }` as sent.
    public func checkOptions(token: String) async throws(PasskeyServiceError) -> Data {
        try await send("POST", "/auth/passkey/check/options", body: Data("{}".utf8), token: token)
    }

    /// `POST /auth/passkey/check/verify` in the session of `token`, with the body of `PasskeyWire.loginBody`.
    ///
    /// A refused passkey is `rejected`. `unauthorized` tells that the session ended.
    public func checkVerify(body: Data, token: String) async throws(PasskeyServiceError) {
        _ = try await send("POST", "/auth/passkey/check/verify", body: body, token: token)
    }

    /// `POST /auth/passkey/register/options`. Returns `{ challengeId, options }` as sent.
    public func registerOptions(deviceLabel: String?) async throws(PasskeyServiceError) -> Data {
        try await send("POST", "/auth/passkey/register/options", body: Self.labelBody(deviceLabel))
    }

    /// `POST /auth/passkey/register/verify` with the body of `PasskeyWire.registrationBody`.
    public func registerVerify(body: Data) async throws(PasskeyServiceError) -> AuthSession {
        try decode(await send("POST", "/auth/passkey/register/verify", body: body))
    }

    /// `GET /auth/session` with the bearer token.
    public func session(token: String) async throws(PasskeyServiceError) -> SessionInfo {
        try decode(await send("GET", "/auth/session", body: nil, token: token))
    }

    /// `POST /auth/logout` with the bearer token.
    public func logout(token: String) async throws(PasskeyServiceError) {
        _ = try await send("POST", "/auth/logout", body: Data("{}".utf8), token: token)
    }

    /// `POST /auth/watch/code` with the label of the watch.
    public func requestWatchCode(deviceLabel: String?) async throws(PasskeyServiceError) -> WatchPairingCode {
        struct Body: Decodable {
            var code: String
            var pollSecret: String
            var expiresAt: Int64
        }
        let body: Body = try decode(await send("POST", "/auth/watch/code", body: Self.labelBody(deviceLabel)))
        return WatchPairingCode(code: body.code, pollSecret: body.pollSecret, expiresAt: body.expiresAt)
    }

    private static func labelBody(_ label: String?) -> Data {
        struct Body: Encodable { var deviceLabel: String? }
        let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = (trimmed?.isEmpty ?? true) ? nil : trimmed
        return (try? JSONEncoder().encode(Body(deviceLabel: value))) ?? Data("{}".utf8)
    }

    private func decode<Value: Decodable>(_ data: Data) throws(PasskeyServiceError) -> Value {
        do { return try JSONDecoder().decode(Value.self, from: data) } catch { throw .unavailable("Unexpected response") }
    }

    private func send(_ method: String, _ path: String, body: Data?, token: String? = nil) async throws(PasskeyServiceError) -> Data {
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        guard let url = URL(string: base + path) else { throw .unavailable("Invalid server address") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let data: Data
        let status: Int
        do {
            (data, status) = try await sender.send(request)
        } catch {
            throw .unavailable(error.localizedDescription)
        }
        switch status {
        case 200..<300: return data
        case 400: throw .rejected(Self.message(data) ?? "Request refused")
        case 401, 403: throw .unauthorized
        case 429: throw .rateLimited
        default: throw .unavailable("Server error \(status)")
        }
    }

    private static func message(_ data: Data) -> String? {
        struct ErrorBody: Decodable { var message: String? }
        return (try? JSONDecoder().decode(ErrorBody.self, from: data))?.message
    }
}
