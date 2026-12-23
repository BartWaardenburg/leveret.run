import Foundation
import HTTPTypes
import OpenAPIRuntime

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A failure of ``URLSessionTransport`` before or after the request.
public enum TransportError: Error, Equatable, Sendable {
    /// The request has no path, or the base URL and the path give no URL.
    case invalidURL
    /// The response is not an HTTP response.
    case notHTTP
}

/// A client transport on `URLSession`. It needs no package beyond Foundation and the runtime.
public struct URLSessionTransport: ClientTransport {
    /// The largest request body that the transport sends, in bytes (16 MB plus the JSON envelope).
    public static let maxRequestBytes = 24 * 1024 * 1024

    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let bodyData: Data?
        if let body {
            bodyData = try await Data(collecting: body, upTo: Self.maxRequestBytes)
        } else {
            bodyData = nil
        }
        let urlRequest = try Self.urlRequest(for: request, body: bodyData, baseURL: baseURL)
        let (data, response) = try await session.data(for: urlRequest)
        guard let http = response as? HTTPURLResponse else { throw TransportError.notHTTP }
        var fields = HTTPFields()
        for (key, value) in http.allHeaderFields {
            guard let name = key as? String, let fieldName = HTTPField.Name(name), let text = value as? String else {
                continue
            }
            fields.append(HTTPField(name: fieldName, value: text))
        }
        return (HTTPResponse(status: .init(code: http.statusCode), headerFields: fields), HTTPBody(data))
    }

    /// Returns the `URLRequest` for `request`. The path of the request goes after the path of `baseURL`.
    public static func urlRequest(for request: HTTPRequest, body: Data?, baseURL: URL) throws -> URLRequest {
        guard let path = request.path else { throw TransportError.invalidURL }
        var base = baseURL.absoluteString
        while base.hasSuffix("/") {
            base.removeLast()
        }
        guard let url = URL(string: base + path) else { throw TransportError.invalidURL }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = request.method.rawValue
        for field in request.headerFields {
            urlRequest.addValue(field.value, forHTTPHeaderField: field.name.canonicalName)
        }
        urlRequest.httpBody = body
        return urlRequest
    }
}

/// Adds `Authorization: Bearer <token>` to each request when the token provider gives a token.
public struct BearerTokenMiddleware: ClientMiddleware {
    private let token: @Sendable () async -> String?

    public init(token: @escaping @Sendable () async -> String?) {
        self.token = token
    }

    public func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let value = await token(), !value.isEmpty {
            request.headerFields[.authorization] = "Bearer \(value)"
        }
        return try await next(request, body, baseURL)
    }
}

/// Tells if the client stopped the request that gave `error`, so the error says nothing about the server or the network.
///
/// The generated client puts the error of the transport inside its own error.
public func isStoppedRequest(_ error: any Error) -> Bool {
    let cause = (error as? ClientError)?.underlyingError ?? error
    return cause is CancellationError || (cause as? URLError)?.code == .cancelled
}
