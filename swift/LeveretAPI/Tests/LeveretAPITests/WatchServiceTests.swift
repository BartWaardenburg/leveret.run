import Foundation
import HTTPTypes
import LeveretAPI
import OpenAPIRuntime
import Testing

/// One request that the fake server received.
private struct ReceivedRequest: Sendable {
    let method: HTTPRequest.Method
    let path: String
    let authorization: String?
    let body: String
}

/// A transport that answers each path with a fixed status and JSON body, and keeps the requests.
private final class FakeServer: ClientTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var received: [ReceivedRequest] = []
    private let routes: [String: (Int, String)]

    init(routes: [String: (Int, String)]) {
        self.routes = routes
    }

    var requests: [ReceivedRequest] {
        lock.withLock { received }
    }

    func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let path = request.path ?? ""
        let text: String
        if let body {
            text = try await String(collecting: body, upTo: 1_000_000)
        } else {
            text = ""
        }
        lock.withLock {
            received.append(
                ReceivedRequest(
                    method: request.method,
                    path: path,
                    authorization: request.headerFields[.authorization],
                    body: text
                )
            )
        }
        guard let (status, json) = routes[path] else { return (HTTPResponse(status: .notFound), nil) }
        var fields = HTTPFields()
        fields[.contentType] = "application/json"
        return (HTTPResponse(status: .init(code: status), headerFields: fields), HTTPBody(json))
    }
}

/// A transport whose requests fail with `error`.
private struct FailingServer: ClientTransport {
    let error: any Error & Sendable

    func send(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        throw error
    }
}

private let serverURL = URL(string: "https://api.example.test")

private func service(_ server: FakeServer, token: String?) throws -> WatchService {
    WatchService(serverURL: try #require(serverURL), transport: server, token: { token })
}

@Test func pairingCodeRequestSendsNoTokenAndReadsTheCode() async throws {
    let server = FakeServer(routes: [
        "/auth/watch/code": (200, #"{"code":"K7Q2ZP","pollSecret":"secret","expiresAt":1797408600000}"#),
    ])
    let code = try await service(server, token: nil).requestPairingCode()
    #expect(code == WatchPairingCode(code: "K7Q2ZP", pollSecret: "secret", expiresAt: 1_797_408_600_000))
    #expect(server.requests.first?.method == .post)
    #expect(server.requests.first?.authorization == nil)
}

@Test func pairingCodeRateLimitIsTyped() async throws {
    let server = FakeServer(routes: [
        "/auth/watch/code": (429, #"{"_tag":"@leveret/contract/TooManyRequestsError","message":"Slow down"}"#),
    ])
    await #expect(throws: WatchServiceError.rateLimited) {
        try await service(server, token: nil).requestPairingCode()
    }
}

@Test func millisecondTimestampsDecodeAsInt64Beyond32Bits() async throws {
    // On `arm64_32`, `Int` holds 32 bits, so a millisecond timestamp must decode into `Int64`.
    let server = FakeServer(routes: [
        "/auth/watch/code": (200, #"{"code":"K7Q2ZP","pollSecret":"secret","expiresAt":4102444800000}"#),
    ])
    let code = try await service(server, token: nil).requestPairingCode()
    let expiresAt: Int64 = code.expiresAt
    #expect(expiresAt == 4_102_444_800_000)
    #expect(expiresAt > Int64(Int32.max))
    let response = Components.Schemas.WatchCodeResponse(code: "K7Q2ZP", pollSecret: "secret", expiresAt: 4_102_444_800_000)
    #expect(MemoryLayout.size(ofValue: response.expiresAt) == 8)
}

@Test func pollReturnsPendingClaimedAndExpired() async throws {
    let code = WatchPairingCode(code: "K7Q2ZP", pollSecret: "secret", expiresAt: 0)
    let pending = FakeServer(routes: ["/auth/watch/poll": (200, #"{"status":"pending"}"#)])
    #expect(try await service(pending, token: nil).pollPairing(code) == .pending)
    #expect(pending.requests.first?.body.contains(#""pollSecret""#) == true)

    let claimed = FakeServer(routes: [
        "/auth/watch/poll": (200, #"{"status":"claimed","sessionToken":"tok","userId":"user-1"}"#),
    ])
    #expect(try await service(claimed, token: nil).pollPairing(code) == .claimed(sessionToken: "tok", userId: "user-1"))

    let expired = FakeServer(routes: [
        "/auth/watch/poll": (401, #"{"_tag":"@leveret/contract/Unauthorized","message":"Expired"}"#),
    ])
    #expect(try await service(expired, token: nil).pollPairing(code) == .expired)
}

@Test func nextRunsSendsTheBearerTokenAndDecodesTheFamily() async throws {
    let server = FakeServer(routes: [
        "/runs/next": (
            200,
            #"{"version":1,"runs":[{"version":1,"id":"p1","name":"Reps","date":"2026-12-16","family":"reps","steps":[]}]}"#
        ),
    ])
    let runs = try await service(server, token: "tok").nextRuns()
    #expect(runs.runs.first?.family == .reps)
    #expect(server.requests.first?.authorization == "Bearer tok")
}

@Test func preparedRunsReadsVersion2AndSendsTheToken() async throws {
    let body = #"{"version":2,"generatedAt":4102444800000,"today":"2026-12-23","runs":[],"routes":[]}"#
    let server = FakeServer(routes: ["/prepared-runs": (200, body)])
    let set = try await service(server, token: "tok").preparedRuns(today: "2026-12-24")
    #expect(set.today == "2026-12-23")
    #expect(server.requests.map(\.path) == ["/prepared-runs"])
    #expect(server.requests.first?.authorization == "Bearer tok")
}

@Test func anOlderServerGivesThePreparedRunsOfVersion1() async throws {
    let server = FakeServer(routes: [
        "/runs/next": (200, #"{"version":1,"runs":[{"version":1,"id":"p1","name":"Reps","date":"2026-12-16","steps":[]}]}"#),
    ])
    let set = try await service(server, token: "tok").preparedRuns(today: "2026-12-16")
    #expect(server.requests.map(\.path) == ["/prepared-runs", "/runs/next"])
    #expect(set.runs.map(\.id) == ["p1"])
    #expect(set.today == "2026-12-16")
}

@Test func aFailureOfPreparedRunsDoesNotAskForVersion1() async throws {
    let unauthorized = #"{"_tag":"@leveret/contract/Unauthorized","message":"No session"}"#
    let refused = FakeServer(routes: ["/prepared-runs": (401, unauthorized), "/runs/next": (200, #"{"version":1,"runs":[]}"#)])
    await #expect(throws: WatchServiceError.unauthorized) {
        try await service(refused, token: nil).preparedRuns(today: "2026-12-16")
    }
    #expect(refused.requests.count == 1)
    let broken = FakeServer(routes: ["/prepared-runs": (200, "{}"), "/runs/next": (200, #"{"version":1,"runs":[]}"#)])
    await #expect(throws: WatchServiceError.self) {
        try await service(broken, token: "tok").preparedRuns(today: "2026-12-16")
    }
    #expect(broken.requests.count == 1)
}

@Test func nextRunsWithoutAValidTokenIsUnauthorized() async throws {
    let server = FakeServer(routes: ["/runs/next": (401, #"{"_tag":"@leveret/contract/Unauthorized","message":"No session"}"#)])
    await #expect(throws: WatchServiceError.unauthorized) {
        try await service(server, token: nil).nextRuns()
    }
    let odd = FakeServer(routes: ["/runs/next": (401, #"{"error":"proxy"}"#)])
    await #expect(throws: WatchServiceError.unauthorized) {
        try await service(odd, token: nil).nextRuns()
    }
}

@Test func uploadSendsBase64AndMapsTheReceiptAndTheConflict() async throws {
    let sha = String(repeating: "a", count: 64)
    let stored = FakeServer(routes: [
        "/runs/run-1/recording": (
            200,
            #"{"version":1,"runId":"run-1","sha256":"\#(sha)","deduplicated":true}"#
        ),
    ])
    let result = try await service(stored, token: "tok").uploadRecording(runId: "run-1", sha256: sha, data: Data([1, 2, 3]))
    #expect(result == .stored(runId: "run-1", sha256: sha, deduplicated: true))
    let request = try #require(stored.requests.first)
    #expect(request.method == .put)
    let sent = try JSONDecoder().decode(Components.Schemas.UploadRecordingRequest.self, from: Data(request.body.utf8))
    #expect(sent == .init(sha256: sha, recordingBase64: "AQID"))

    let conflict = FakeServer(routes: [
        "/runs/run-1/recording": (409, #"{"_tag":"@leveret/contract/ConflictError","message":"Different hash"}"#),
    ])
    let conflictResult = try await service(conflict, token: "tok")
        .uploadRecording(runId: "run-1", sha256: sha, data: Data([1]))
    #expect(conflictResult == .conflict)
}

@Test func urlRequestKeepsTheBasePath() throws {
    let base = try #require(URL(string: "https://example.test/api/"))
    var request = HTTPRequest(method: .put, scheme: nil, authority: nil, path: "/runs/r1/recording")
    request.headerFields[.authorization] = "Bearer tok"
    let urlRequest = try URLSessionTransport.urlRequest(for: request, body: Data([1]), baseURL: base)
    #expect(urlRequest.url?.absoluteString == "https://example.test/api/runs/r1/recording")
    #expect(urlRequest.httpMethod == "PUT")
    #expect(urlRequest.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
    #expect(urlRequest.httpBody == Data([1]))
}

/// The watch shows a failed upload as a failure, but a stopped request says nothing about the server.
@Test func aStoppedRequestIsNoFailureOfTheServer() async throws {
    let url = try #require(serverURL)
    for stopped: any Error & Sendable in [URLError(.cancelled), CancellationError()] {
        let service = WatchService(serverURL: url, transport: FailingServer(error: stopped), token: { "t" })
        await #expect(throws: WatchServiceError.cancelled) {
            try await service.uploadRecording(runId: "run", sha256: "00", data: Data())
        }
        await #expect(throws: WatchServiceError.cancelled) { try await service.preparedRuns(today: "2026-12-23") }
    }
    let lost = WatchService(serverURL: url, transport: FailingServer(error: URLError(.timedOut)), token: { "t" })
    do {
        _ = try await lost.uploadRecording(runId: "run", sha256: "00", data: Data())
        Issue.record("The upload must fail")
    } catch {
        guard case .unavailable = error else {
            Issue.record("A lost network gives \(error)")
            return
        }
    }
}

/// One recording that the server cannot store must not stop the uploads behind it. Without an answer the next upload
/// fails too, so the pass stops.
@Test(arguments: [
    (500, #"{"_tag":"@leveret/contract/InternalError","message":"Failed"}"#, WatchServiceError.server, false),
    (500, "<html>", .server, false),
    (502, "{}", .server, false),
    (413, "{}", .server, false),
    (200, "{}", .server, false),
    (429, "{}", .rateLimited, true),
    (401, "{}", .unauthorized, true),
])
func anAnswerOfTheServerStopsOnlyTheUploadOfOneRecording(
    status: Int, body: String, expected: WatchServiceError, stops: Bool
) async throws {
    let server = FakeServer(routes: ["/runs/run-1/recording": (status, body)])
    await #expect(throws: expected) {
        try await service(server, token: "tok").uploadRecording(runId: "run-1", sha256: "00", data: Data([1]))
    }
    #expect(expected.stopsUploads == stops)
}

@Test(arguments: [URLError.Code.timedOut, .notConnectedToInternet, .networkConnectionLost])
func anUploadWithoutAnAnswerStopsTheOthers(code: URLError.Code) async throws {
    let lost = WatchService(serverURL: try #require(serverURL), transport: FailingServer(error: URLError(code)), token: { "t" })
    do {
        _ = try await lost.uploadRecording(runId: "run", sha256: "00", data: Data())
        Issue.record("The upload must fail")
    } catch {
        #expect(error.stopsUploads)
        #expect(error != .server)
    }
}

@Test func theEndOfASessionUsesItsOwnTokenAndNamesNoOtherSession() async throws {
    let server = FakeServer(routes: ["/auth/logout": (200, #"{"ok":true}"#)])
    try await service(server, token: "old").endSession()
    let request = try #require(server.requests.first)
    #expect(request.method == .post)
    #expect(request.authorization == "Bearer old")
    #expect(request.body.isEmpty)

    // The server ended the session before, so there is nothing left to end.
    let ended = FakeServer(routes: ["/auth/logout": (401, #"{"_tag":"@leveret/contract/Unauthorized","message":"No session"}"#)])
    try await service(ended, token: "old").endSession()

    for (status, error) in [(500, WatchServiceError.server), (403, .server), (429, .rateLimited)] {
        let failing = FakeServer(routes: ["/auth/logout": (status, "{}")])
        await #expect(throws: error) { try await service(failing, token: "old").endSession() }
    }
}
