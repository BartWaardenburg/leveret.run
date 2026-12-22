import Foundation
import LeveretAPI
import Testing

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A sender that answers each path with a fixed status and body, and keeps the requests.
private final class FakeSender: HTTPSending, @unchecked Sendable {
    private let lock = NSLock()
    private var received: [URLRequest] = []
    private let routes: [String: (Int, String)]

    init(routes: [String: (Int, String)]) {
        self.routes = routes
    }

    var requests: [URLRequest] { lock.withLock { received } }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        lock.withLock { received.append(request) }
        guard let path = request.url?.path, let (status, body) = routes[path] else { return (Data(), 404) }
        return (Data(body.utf8), status)
    }
}

private let base = URL(string: "https://leveret.run/api/")

@Test func theLoginOptionsComeBackAsSent() async throws {
    let options = "{\"challengeId\":\"c1\",\"options\":{\"challenge\":\"AQID\",\"rpId\":\"leveret.run\"}}"
    let sender = FakeSender(routes: ["/api/auth/passkey/login/options": (200, options)])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    let data = try await service.loginOptions()
    #expect(String(decoding: data, as: UTF8.self) == options)
    let request = try #require(sender.requests.first)
    #expect(request.httpMethod == "POST")
    #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
}

@Test func theVerifyGivesTheSession() async throws {
    let session = "{\"userId\":\"u1\",\"deviceId\":\"d1\",\"sessionToken\":\"tok\",\"expiresAt\":42}"
    let sender = FakeSender(routes: ["/api/auth/passkey/login/verify": (200, session)])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    let result = try await service.loginVerify(body: Data("{\"challengeId\":\"c1\"}".utf8))
    #expect(result == AuthSession(userId: "u1", deviceId: "d1", sessionToken: "tok", expiresAt: 42))
    #expect(sender.requests.first?.httpBody == Data("{\"challengeId\":\"c1\"}".utf8))
    #expect(sender.requests.first?.value(forHTTPHeaderField: "Content-Type") == "application/json")
}

@Test func aRefusedPasskeyIsUnauthorized() async throws {
    let sender = FakeSender(routes: ["/api/auth/passkey/login/verify": (401, "{\"message\":\"Passkey authentication failed.\"}")])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    await #expect(throws: PasskeyServiceError.unauthorized) { try await service.loginVerify(body: Data("{}".utf8)) }
}

@Test func aBadRequestGivesTheMessageOfTheServer() async throws {
    let sender = FakeSender(routes: ["/api/auth/passkey/register/verify": (400, "{\"message\":\"Invalid WebAuthn registration response\"}")])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    await #expect(throws: PasskeyServiceError.rejected("Invalid WebAuthn registration response")) {
        try await service.registerVerify(body: Data("{}".utf8))
    }
}

@Test func theSessionCheckSendsTheBearerToken() async throws {
    let sender = FakeSender(routes: ["/api/auth/session": (200, "{\"userId\":\"u1\",\"deviceId\":\"d1\",\"expiresAt\":7}")])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    let info = try await service.session(token: "tok")
    #expect(info == SessionInfo(userId: "u1", deviceId: "d1", expiresAt: 7))
    #expect(sender.requests.first?.httpMethod == "GET")
    #expect(sender.requests.first?.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
}

@Test func theWatchCodeRequestCarriesTheLabel() async throws {
    let sender = FakeSender(routes: ["/api/auth/watch/code": (200, "{\"code\":\"123456\",\"pollSecret\":\"s\",\"expiresAt\":9}")])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    let code = try await service.requestWatchCode(deviceLabel: " Apple Watch ")
    #expect(code == WatchPairingCode(code: "123456", pollSecret: "s", expiresAt: 9))
    let body = try #require(sender.requests.first?.httpBody)
    #expect(String(decoding: body, as: UTF8.self) == "{\"deviceLabel\":\"Apple Watch\"}")
}

@Test func theRegistrationOptionsLeaveOutAnEmptyLabel() async throws {
    let sender = FakeSender(routes: ["/api/auth/passkey/register/options": (200, "{}")])
    let service = PasskeyService(baseURL: try #require(base), sender: sender)
    _ = try await service.registerOptions(deviceLabel: "")
    let body = try #require(sender.requests.first?.httpBody)
    #expect(String(decoding: body, as: UTF8.self) == "{}")
}
