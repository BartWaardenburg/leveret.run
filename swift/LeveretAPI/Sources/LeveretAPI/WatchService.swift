import Foundation
import OpenAPIRuntime

/// A pairing code that the watch shows until a signed-in runner claims it on the web.
public struct WatchPairingCode: Hashable, Sendable {
    public let code: String
    public let pollSecret: String
    /// The end of the validity of the code, in milliseconds since 1970.
    public let expiresAt: Int64

    public init(code: String, pollSecret: String, expiresAt: Int64) {
        self.code = code
        self.pollSecret = pollSecret
        self.expiresAt = expiresAt
    }
}

/// The state of a pairing code on the server.
public enum WatchPairingStatus: Hashable, Sendable {
    /// The code waits for its claim, or for the delivery of its token.
    case pending
    /// A runner claimed the code. The token is the watch-scoped bearer token. The server gives it one time.
    /// `userId` is the account of the runner.
    case claimed(sessionToken: String, userId: String)
    /// The code expired or the server does not know it. The watch must ask for a new code.
    case expired
}

/// The result of an upload of a recording.
public enum WatchUploadResult: Hashable, Sendable {
    /// The server stored the recording, now or before. The receipt gives the run and the SHA-256
    /// that the server stored. The caller removes the recording from the queue only when both
    /// match the queued recording.
    case stored(runId: String, sha256: String, deduplicated: Bool)
    /// The server has a different recording for this run. A retry does not help.
    case conflict
    /// The server refused the recording as invalid. A retry does not help.
    case rejected(message: String)
}

/// A failure of a watch request that a retry can fix, or that needs a new pairing.
public enum WatchServiceError: Error, Hashable, Sendable {
    /// The watch token is missing, expired or revoked. The watch must pair again.
    case unauthorized
    /// The server allows no more requests for now.
    case rateLimited
    /// The watch stopped the request. This says nothing about the server or the network.
    case cancelled
    /// The server answered with an error, or with an answer that the watch cannot read.
    case server
    /// No answer came: there is no network, or the server took too long.
    case unavailable(String)

    /// `true` when the next recording of an upload pass would fail in the same way.
    ///
    /// An answer of the server says something about one recording, so the pass goes on with the next one. A limit counts
    /// for the account, an ended session for each request, and a missing answer for the connection. A server that takes
    /// too long gives no answer, so it costs one time limit for each pass, and not one for each recording.
    public var stopsUploads: Bool {
        switch self {
        case .server: false
        case .unauthorized, .rateLimited, .cancelled, .unavailable: true
        }
    }
}

/// The requests of the watch application, on top of the generated client.
public struct WatchService: Sendable {
    private let client: Client

    /// Creates a service for the API at `serverURL`. `token` gives the stored watch token, or `nil` before pairing.
    public init(
        serverURL: URL,
        transport: any ClientTransport = URLSessionTransport(),
        token: @escaping @Sendable () async -> String?
    ) {
        client = Client(
            serverURL: serverURL,
            transport: transport,
            middlewares: [BearerTokenMiddleware(token: token)]
        )
    }

    /// Asks the server for a new pairing code.
    public func requestPairingCode() async throws(WatchServiceError) -> WatchPairingCode {
        let output: Operations.Auth_watchCode.Output
        do {
            output = try await client.auth_watchCode(.init(body: .json(.init())))
        } catch {
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return WatchPairingCode(code: body.code, pollSecret: body.pollSecret, expiresAt: body.expiresAt)
        case .tooManyRequests:
            throw .rateLimited
        default:
            throw .unavailable("Pairing code refused")
        }
    }

    /// Asks the server whether a runner claimed `code`.
    public func pollPairing(_ code: WatchPairingCode) async throws(WatchServiceError) -> WatchPairingStatus {
        let output: Operations.Auth_watchPoll.Output
        do {
            output = try await client.auth_watchPoll(
                .init(body: .json(.init(code: code.code, pollSecret: code.pollSecret)))
            )
        } catch {
            if Self.status(of: error) == 401 || Self.status(of: error) == 400 { return .expired }
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            switch body {
            case .WatchPollPending:
                return .pending
            case let .WatchPollClaimed(claimed):
                return .claimed(sessionToken: claimed.sessionToken, userId: claimed.userId)
            }
        case .unauthorized, .badRequest:
            return .expired
        default:
            throw .unavailable("Pairing poll failed")
        }
    }

    /// Returns the prepared runs of the next days with their routes, from `GET /prepared-runs`.
    ///
    /// A server without that endpoint answers 404. The watch then reads `GET /runs/next`, which has no routes.
    /// `today` is the calendar day of the watch, for the result of that older server.
    public func preparedRuns(today: String) async throws(WatchServiceError) -> Components.Schemas.PreparedRunSet {
        let output: Operations.PreparedRuns_list.Output
        do {
            output = try await client.preparedRuns_list(.init())
        } catch {
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return body
        case .unauthorized:
            throw .unauthorized
        case .undocumented(statusCode: 404, _):
            return .init(try await nextRuns(), today: today)
        default:
            throw .unavailable("Prepared runs not available")
        }
    }

    /// Returns the prepared runs of the next days in version 1, without routes.
    public func nextRuns() async throws(WatchServiceError) -> Components.Schemas.PreparedRuns {
        let output: Operations.Runs_next.Output
        do {
            output = try await client.runs_next(.init())
        } catch {
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return body
        case .unauthorized:
            throw .unauthorized
        default:
            throw .unavailable("Prepared runs not available")
        }
    }

    /// Sends one recording with `PUT /runs/:runId/recording`. The server accepts a repeated upload of the same bytes.
    public func uploadRecording(runId: String, sha256: String, data: Data) async throws(WatchServiceError) -> WatchUploadResult {
        let output: Operations.Runs_uploadRecording.Output
        do {
            output = try await client.runs_uploadRecording(
                .init(
                    path: .init(runId: runId),
                    body: .json(.init(sha256: sha256, recordingBase64: data.base64EncodedString()))
                )
            )
        } catch {
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .server }
            return .stored(runId: body.runId, sha256: body.sha256, deduplicated: body.deduplicated)
        case .conflict:
            return .conflict
        case let .badRequest(response):
            guard case let .json(body) = response.body else { return .rejected(message: "Bad request") }
            return .rejected(message: body.message)
        case .unauthorized:
            throw .unauthorized
        case .undocumented(statusCode: 429, _):
            throw .rateLimited
        default:
            throw .server
        }
    }

    /// Ends the session of the token of this service with `POST /auth/logout`. The server ends no other session.
    ///
    /// A session that the server ended before gives no error.
    public func endSession() async throws(WatchServiceError) {
        let output: Operations.Auth_logout.Output
        do {
            output = try await client.auth_logout(.init())
        } catch {
            if Self.status(of: error) == 401 { return }
            throw Self.classify(error)
        }
        switch output {
        case .ok, .unauthorized: return
        case .undocumented(statusCode: 429, _): throw .rateLimited
        default: throw .server
        }
    }

    /// Maps a thrown client error to a service error. A response with an unexpected body still gives its status.
    private static func classify(_ error: any Error) -> WatchServiceError {
        if isCancellation(error) { return .cancelled }
        switch status(of: error) {
        case 401:
            return .unauthorized
        case 429:
            return .rateLimited
        case .some:
            return .server
        case nil:
            return .unavailable(error.localizedDescription)
        }
    }

    /// `true` when the caller stopped the request: its task or the URL task was cancelled.
    private static func isCancellation(_ error: any Error) -> Bool {
        let cause = (error as? ClientError)?.underlyingError ?? error
        return cause is CancellationError || (cause as? URLError)?.code == .cancelled
    }

    private static func status(of error: any Error) -> Int? {
        guard let clientError = error as? ClientError else { return nil }
        return clientError.response?.status.code
    }
}
