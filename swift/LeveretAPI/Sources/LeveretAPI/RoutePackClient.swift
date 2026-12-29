import Foundation
import HTTPTypes
import OpenAPIRuntime

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The result of `GET /routes/:routeId/pack`.
public enum RoutePackFetchResult: Equatable, Sendable {
    /// A binary `LRP1` route pack with its optional server `ETag`.
    case ok(Data, etag: String?)
    /// The server matched `If-None-Match` (HTTP 304).
    case notModified(etag: String?)
    /// No route pack is available for this route or server (HTTP 204).
    case empty
    /// The session token is invalid or lacks permission (HTTP 401 or 403).
    case unauthorized
    /// The route does not exist for this account (HTTP 404).
    case notFound
    /// Another HTTP status from the server.
    case serverError(Int)
}

/// Fetches `GET /routes/:routeId/pack` through the generated `LeveretAPI` client with optional `If-None-Match`.
public struct RoutePackClient: Sendable {
    private let baseURL: URL
    private let transport: any ClientTransport
    private let token: @Sendable () async -> String?

    public init(baseURL: URL, session: URLSession = .shared, token: @escaping @Sendable () async -> String?) {
        self.baseURL = baseURL
        transport = URLSessionTransport(session: session)
        self.token = token
    }

    public init(baseURL: URL, transport: any ClientTransport, token: @escaping @Sendable () async -> String?) {
        self.baseURL = baseURL
        self.transport = transport
        self.token = token
    }

    /// Requests the binary route pack for `routeId`, reading at most `maxBytes`.
    public func fetch(
        routeId: String,
        ifNoneMatch: String? = nil,
        maxBytes: Int = 393_216
    ) async throws -> RoutePackFetchResult {
        let capture = ETagCapture()
        let middleware = ConditionalETagMiddleware(ifNoneMatch: ifNoneMatch, capture: capture)
        let client = Client(
            serverURL: baseURL,
            transport: transport,
            middlewares: [BearerTokenMiddleware(token: token), middleware]
        )
        let output = try await client.routes_pack(.init(path: .init(routeId: routeId)))
        let etag = await capture.value
        switch output {
        case let .ok(response):
            guard case let .applicationVnd_leveret_routePack(body) = response.body else {
                return .serverError(200)
            }
            let data = try await Data(collecting: body, upTo: maxBytes)
            return .ok(data, etag: etag)
        case .unauthorized, .forbidden:
            return .unauthorized
        case .notFound:
            return .notFound
        case .internalServerError:
            return .serverError(500)
        case let .undocumented(statusCode, _):
            switch statusCode {
            case 204: return .empty
            case 304: return .notModified(etag: etag)
            default: return .serverError(statusCode)
            }
        }
    }
}

private actor ETagCapture {
    var value: String?

    func set(_ next: String?) {
        value = next
    }
}

private struct ConditionalETagMiddleware: ClientMiddleware {
    let ifNoneMatch: String?
    let capture: ETagCapture

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let ifNoneMatch, !ifNoneMatch.isEmpty {
            request.headerFields[.ifNoneMatch] = ifNoneMatch
        }
        let (response, responseBody) = try await next(request, body, baseURL)
        await capture.set(response.headerFields[.eTag])
        return (response, responseBody)
    }
}
