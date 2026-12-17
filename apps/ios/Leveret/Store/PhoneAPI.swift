import Foundation
import LeveretAPI
import LeveretCore

/// A failure of a phone request.
enum PhoneAPIError: Error, Equatable, Sendable {
    /// The session token is missing, expired or revoked.
    case unauthorized
    /// The server does not know the item.
    case notFound
    /// The server refused the request as invalid. A retry does not help.
    case rejected(String)
    /// The server allows no more requests for now.
    case rateLimited
    /// The server or the network failed. A retry can help.
    case unavailable(String)

    /// A short text for the sync log and the error banner.
    var message: String {
        switch self {
        case .unauthorized: "Session expired"
        case .notFound: "Not found"
        case let .rejected(text): text
        case .rateLimited: "Too many requests"
        case let .unavailable(text): text
        }
    }
}

/// The result of `POST /imports/fit`.
struct ImportReceipt: Codable, Hashable, Sendable {
    var runId: String
    var deduplicated: Bool
}

/// The requests of the phone application.
///
/// The generated client of `LeveretAPI` sends the requests whose documents it decodes in full:
/// prepared runs, records, routes, run and route removal, and the watch claim. The other requests use
/// the Codable copies in `PhoneModels.swift`, because the generated types leave out the nullable fields
/// and refuse the documents of the server.
struct PhoneAPI: Sendable {
    let baseURL: URL
    private let token: String
    private let session: URLSession
    private let client: Client

    init(baseURL: URL, token: String, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.token = token
        self.session = session
        client = Client(
            serverURL: baseURL,
            transport: URLSessionTransport(session: session),
            middlewares: [BearerTokenMiddleware(token: { token })]
        )
    }

    // MARK: Generated client

    /// `GET /runs/next`.
    func nextRuns() async throws(PhoneAPIError) -> [PlannedRun] {
        let output: Operations.Runs_next.Output
        do { output = try await client.runs_next(.init()) } catch { throw Self.classify(error) }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return body.runs.map(PlannedRun.init(prepared:))
        case .unauthorized: throw .unauthorized
        default: throw .unavailable("Prepared runs not available")
        }
    }

    /// `GET /records`.
    func records() async throws(PhoneAPIError) -> RecordsReport {
        let output: Operations.Records_list.Output
        do { output = try await client.records_list(.init()) } catch { throw Self.classify(error) }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return RecordsReport(year: body.year, distances: body.distances.map { set in
                DistanceRecordSet(
                    distanceM: set.distanceM,
                    allTime: set.allTime.map(Self.effort),
                    currentYear: set.currentYear.map(Self.effort)
                )
            })
        case .unauthorized: throw .unauthorized
        default: throw .unavailable("Records not available")
        }
    }

    /// `GET /routes`.
    func routes() async throws(PhoneAPIError) -> [RouteRecord] {
        let output: Operations.Routes_list.Output
        do { output = try await client.routes_list(.init()) } catch { throw Self.classify(error) }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return body.routes.map(RouteRecord.init(saved:))
        case .unauthorized: throw .unauthorized
        default: throw .unavailable("Routes not available")
        }
    }

    /// `DELETE /routes/:id`.
    func deleteRoute(id: String) async throws(PhoneAPIError) {
        let output: Operations.Routes_remove.Output
        do { output = try await client.routes_remove(.init(path: .init(routeId: id))) } catch { throw Self.classify(error) }
        switch output {
        case .ok: return
        case .unauthorized: throw .unauthorized
        case .notFound: throw .notFound
        default: throw .unavailable("Route not removed")
        }
    }

    /// `DELETE /runs/:id`.
    func deleteRun(id: String) async throws(PhoneAPIError) {
        let output: Operations.Runs_remove.Output
        do { output = try await client.runs_remove(.init(path: .init(runId: id))) } catch { throw Self.classify(error) }
        switch output {
        case .ok: return
        case .unauthorized: throw .unauthorized
        case .notFound: throw .notFound
        default: throw .unavailable("Run not removed")
        }
    }

    /// `POST /auth/watch/claim` with the code that the watch shows.
    func claimWatch(code: String) async throws(PhoneAPIError) -> WatchLink {
        let output: Operations.Auth_watchClaim.Output
        do {
            output = try await client.auth_watchClaim(.init(body: .json(.init(code: code))))
        } catch {
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return WatchLink(deviceId: body.deviceId, deviceLabel: body.deviceLabel, expiresAt: body.expiresAt)
        case let .badRequest(response):
            guard case let .json(body) = response.body else { throw .rejected("Code not valid") }
            throw .rejected(body.message)
        case .unauthorized: throw .unauthorized
        case .tooManyRequests: throw .rateLimited
        default: throw .unavailable("Pairing failed")
        }
    }

    // MARK: JSON requests

    /// `GET /runs`.
    func runs() async throws(PhoneAPIError) -> [RunRecord] {
        let body: RunsBody = try await request("GET", "/runs")
        return body.runs
    }

    /// `GET /runs/:id`.
    func runDetail(id: String) async throws(PhoneAPIError) -> RunDetail {
        try await request("GET", "/runs/\(try Self.segment(id))")
    }

    /// `PATCH /runs/:id`.
    func updateRun(id: String, patch: RunPatch) async throws(PhoneAPIError) -> RunRecord {
        let body: RunBody = try await request("PATCH", "/runs/\(try Self.segment(id))", body: patch)
        return body.run
    }

    /// `GET /fitness`.
    func fitness() async throws(PhoneAPIError) -> FitnessReport {
        try await request("GET", "/fitness")
    }

    /// `GET /shoes`.
    func shoes() async throws(PhoneAPIError) -> [ShoeRecord] {
        let body: ShoesBody = try await request("GET", "/shoes")
        return body.shoes
    }

    /// `POST /shoes`, then `PATCH /shoes/:id` for a limit, because the create request takes only the brand and the model.
    func createShoe(brand: String, model: String, limitKm: Double?) async throws(PhoneAPIError) -> ShoeRecord {
        let created: ShoeBody = try await request("POST", "/shoes", body: NewShoe(brand: brand, model: model))
        guard let limitKm else { return created.shoe }
        return try await updateShoe(id: created.shoe.id, patch: ShoePatch(limitKm: limitKm))
    }

    /// `PATCH /shoes/:id`.
    func updateShoe(id: String, patch: ShoePatch) async throws(PhoneAPIError) -> ShoeRecord {
        let body: ShoeBody = try await request("PATCH", "/shoes/\(try Self.segment(id))", body: patch)
        return body.shoe
    }

    /// `POST /routes`.
    func createRoute(_ route: NewRoute) async throws(PhoneAPIError) -> RouteRecord {
        let body: RouteBody = try await request("POST", "/routes", body: route)
        return body.route
    }

    /// `GET /stretches`.
    func stretches() async throws(PhoneAPIError) -> [StretchRecord] {
        let body: StretchesBody = try await request("GET", "/stretches")
        return body.stretches
    }

    /// `GET /settings`.
    func settings() async throws(PhoneAPIError) -> SettingsRecord {
        let body: SettingsBody = try await request("GET", "/settings")
        return body.settings
    }

    /// `PATCH /settings`.
    func updateSettings(_ patch: SettingsPatch) async throws(PhoneAPIError) -> SettingsRecord {
        let body: SettingsBody = try await request("PATCH", "/settings", body: patch)
        return body.settings
    }

    /// `POST /imports/fit`.
    func importFit(filename: String, data: Data) async throws(PhoneAPIError) -> ImportReceipt {
        try await request("POST", "/imports/fit", body: FitUpload(filename: filename, fitBase64: data.base64EncodedString()))
    }

    /// A new route for `POST /routes`.
    struct NewRoute: Encodable, Sendable {
        var name: String
        var distanceM: Double
        var elevationGainM: Double
        var shape: RouteShapeChoice
        var surfaceBreakdown: [BreakdownShare]
        var waytypeBreakdown: [BreakdownShare]
        var polyline: String
    }

    private struct NewShoe: Encodable { var brand: String; var model: String }
    private struct FitUpload: Encodable { var filename: String; var fitBase64: String }
    private struct RunsBody: Decodable { var runs: [RunRecord] }
    private struct RunBody: Decodable { var run: RunRecord }
    private struct ShoesBody: Decodable { var shoes: [ShoeRecord] }
    private struct ShoeBody: Decodable { var shoe: ShoeRecord }
    private struct RouteBody: Decodable { var route: RouteRecord }
    private struct StretchesBody: Decodable { var stretches: [StretchRecord] }
    private struct SettingsBody: Decodable { var settings: SettingsRecord }
    private struct ErrorBody: Decodable { var message: String? }
    private struct NoBody: Encodable {}

    private func request<Response: Decodable>(_ method: String, _ path: String) async throws(PhoneAPIError) -> Response {
        try await request(method, path, body: Optional<NoBody>.none)
    }

    private func request<Body: Encodable, Response: Decodable>(
        _ method: String,
        _ path: String,
        body: Body?
    ) async throws(PhoneAPIError) -> Response {
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        guard let url = URL(string: base + path) else { throw .unavailable("Invalid server address") }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
            do { urlRequest.httpBody = try JSONEncoder().encode(body) } catch { throw .rejected("Request not encodable") }
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: urlRequest)
        } catch {
            throw .unavailable(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw .unavailable("Not an HTTP response") }
        switch http.statusCode {
        case 200..<300:
            do { return try JSONDecoder().decode(Response.self, from: data) } catch { throw .unavailable("Unexpected response") }
        case 400:
            throw .rejected((try? JSONDecoder().decode(ErrorBody.self, from: data))?.message ?? "Request refused")
        case 401, 403: throw .unauthorized
        case 404: throw .notFound
        case 429: throw .rateLimited
        default: throw .unavailable("Server error \(http.statusCode)")
        }
    }

    /// Returns `id` as one path segment, or throws for an identifier that could change the path.
    private static func segment(_ id: String) throws(PhoneAPIError) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        guard !id.isEmpty, id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { throw .rejected("Invalid identifier") }
        return id
    }

    private static func effort(_ record: Components.Schemas.BestEffortRecord) -> EffortRecord {
        EffortRecord(distanceM: record.distanceM, elapsedSeconds: record.elapsedSeconds, date: record.date, runId: record.runId)
    }

    /// Maps a thrown error of the generated client. The client returns each documented status as an output,
    /// so a thrown error is a network failure or a body that does not decode.
    private static func classify(_ error: any Error) -> PhoneAPIError {
        .unavailable(error.localizedDescription)
    }
}
