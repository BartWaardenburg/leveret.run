import Foundation
import HTTPTypes
import LeveretAPI
import OpenAPIRuntime
import Testing

private struct PackRequestRecord: Sendable {
    let path: String
    let authorization: String?
    let ifNoneMatch: String?
}

private final class FakePackTransport: ClientTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var received: [PackRequestRecord] = []
    private let responder: @Sendable (HTTPRequest) -> (Int, HTTPFields, Data?)

    init(responder: @escaping @Sendable (HTTPRequest) -> (Int, HTTPFields, Data?)) {
        self.responder = responder
    }

    var requests: [PackRequestRecord] {
        lock.withLock { received }
    }

    func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        lock.withLock {
            received.append(PackRequestRecord(
                path: request.path ?? "",
                authorization: request.headerFields[.authorization],
                ifNoneMatch: request.headerFields[.ifNoneMatch]
            ))
        }
        let (status, fields, data) = responder(request)
        return (HTTPResponse(status: .init(code: status), headerFields: fields), data.map { HTTPBody($0) })
    }
}

@Suite struct RoutePackClientTests {
    private let baseURL = URL(string: "https://api.example.test")!

    @Test func fetchesBinaryPackAndCapturesETag() async throws {
        let payload = Data([0x4C, 0x52, 0x50, 0x31, 0x01])
        let transport = FakePackTransport { _ in
            var fields = HTTPFields()
            fields[.contentType] = "application/vnd.leveret.route-pack"
            fields[.eTag] = "\"hash-tiles-1\""
            return (200, fields, payload)
        }
        let client = RoutePackClient(baseURL: baseURL, transport: transport, token: { "tok-1" })
        let result = try await client.fetch(routeId: "route_1")
        #expect(result == .ok(payload, etag: "\"hash-tiles-1\""))
        #expect(transport.requests.first?.path == "/routes/route_1/pack")
        #expect(transport.requests.first?.authorization == "Bearer tok-1")
        #expect(transport.requests.first?.ifNoneMatch == nil)
    }

    @Test func forwardsIfNoneMatchAndHandles304() async throws {
        let transport = FakePackTransport { request in
            var fields = HTTPFields()
            fields[.eTag] = "\"hash-tiles-1\""
            if request.headerFields[.ifNoneMatch] == "\"hash-tiles-1\"" {
                return (304, fields, nil)
            }
            return (500, fields, nil)
        }
        let client = RoutePackClient(baseURL: baseURL, transport: transport, token: { "tok-1" })
        let result = try await client.fetch(routeId: "route_1", ifNoneMatch: "\"hash-tiles-1\"")
        #expect(result == .notModified(etag: "\"hash-tiles-1\""))
        #expect(transport.requests.first?.ifNoneMatch == "\"hash-tiles-1\"")
    }

    @Test func treats204AsEmptyWithoutError() async throws {
        let transport = FakePackTransport { _ in
            (204, HTTPFields(), nil)
        }
        let client = RoutePackClient(baseURL: baseURL, transport: transport, token: { "tok-1" })
        let result = try await client.fetch(routeId: "route_1")
        #expect(result == .empty)
    }

    @Test func maps401And404Cleanly() async throws {
        let unauthorizedTransport = FakePackTransport { _ in
            var fields = HTTPFields()
            fields[.contentType] = "application/json"
            return (401, fields, Data(#"{"_tag":"@leveret/contract/Unauthorized","message":"no"}"#.utf8))
        }
        let unauthClient = RoutePackClient(baseURL: baseURL, transport: unauthorizedTransport, token: { nil })
        #expect(try await unauthClient.fetch(routeId: "route_1") == .unauthorized)

        let notFoundTransport = FakePackTransport { _ in
            var fields = HTTPFields()
            fields[.contentType] = "application/json"
            return (404, fields, Data(#"{"_tag":"@leveret/contract/NotFoundError","message":"missing"}"#.utf8))
        }
        let notFoundClient = RoutePackClient(baseURL: baseURL, transport: notFoundTransport, token: { "tok-1" })
        #expect(try await notFoundClient.fetch(routeId: "route_1") == .notFound)
    }
}
