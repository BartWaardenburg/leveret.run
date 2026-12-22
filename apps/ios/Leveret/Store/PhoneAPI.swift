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
    /// The server makes no plan for this reason.
    case refused(PlanRefusal)
    /// The server has another version of the item than the request started from, or it deleted the item.
    case conflict
    /// The server allows no more requests for now.
    case rateLimited
    /// The server or the network failed. A retry can help.
    case unavailable(String)

    /// `true` when the server can have the write of the request.
    var isUncertain: Bool { if case .unavailable = self { true } else { false } }

    /// A short text for the sync log and the error banner.
    var message: String {
        switch self {
        case .unauthorized: "Session expired"
        case .notFound: "Not found"
        case let .rejected(text): text
        case let .refused(reason): reason.title
        case .conflict: "Changed on another device"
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

/// The scheduled runs that a write changed, from `ScheduledRunBatchResponse`.
struct ScheduledRunChange: Decodable, Sendable {
    var runs: [ScheduledRun]
    var deletedIds: [String]
}

/// The requests of the phone application.
///
/// The generated client of `LeveretAPI` sends the requests whose documents it decodes in full:
/// prepared runs, run and route removal, and the watch claim. The other requests use
/// the Codable copies in `PhoneModels.swift` and `LeveretCore`, because the generated types leave out the
/// nullable fields and refuse the documents of the server. For example, the generated records type
/// refuses a best effort with `avgHr` and a `null` `avgPower`.
struct PhoneAPI: Sendable {
    let baseURL: URL
    private let token: String
    private let session: URLSession
    private let client: Client

    /// A session without a response cache, so no response of an account stays on disk outside the account cache.
    static let uncached: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()

    init(baseURL: URL, token: String, session: URLSession = Self.uncached) {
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

    /// `GET /runs/next`: the document as the generated type encodes it, for a watch build that does not read
    /// `GET /prepared-runs`.
    ///
    /// The watch decodes the same generated type, so the phone can pass the document to the watch.
    func nextRuns() async throws(PhoneAPIError) -> Data? {
        let output: Operations.Runs_next.Output
        do { output = try await client.runs_next(.init()) } catch { throw Self.classify(error) }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return try? JSONEncoder().encode(body)
        case .unauthorized: throw .unauthorized
        default: throw .unavailable("Prepared runs not available")
        }
    }

    /// `GET /routes`.
    ///
    /// The generated `SavedRoute` leaves out the nullable `elevation` and refuses the document of the server.
    func routes() async throws(PhoneAPIError) -> ListAnswer<RouteRecord> {
        let body: RoutesBody = try await request("GET", "/routes")
        return ListAnswer(body.routes, unreadableIds: body.unreadableIds)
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

    /// `GET /map/manifest`: the tiles and the labels of the server.
    ///
    /// The generated `MapManifest` leaves out the nullable `tileUrlTemplate` and `bounds` and refuses the
    /// document of the server, so the phone decodes the copy in `LeveretCore`.
    func mapManifest() async throws(PhoneAPIError) -> MapTileManifest {
        try await request("GET", "/map/manifest")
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

    // MARK: Scheduled runs

    /// `GET /scheduled-runs` for the days `from` to `to`.
    func scheduledRuns(from: String, to: String) async throws(PhoneAPIError) -> ListAnswer<ScheduledRun> {
        let body: ScheduledRunsBody = try await request("GET", "/scheduled-runs?from=\(try Self.segment(from))&to=\(try Self.segment(to))")
        return ListAnswer(body.runs, unreadableIds: body.unreadableIds)
    }

    /// Sends the writes: one with `PUT` or `DELETE`, more with one batch that the server takes in full or not at all.
    func write(_ operations: [ScheduledRunOperation]) async throws(PhoneAPIError) -> ScheduledRunChange {
        guard operations.count == 1, let operation = operations.first else {
            return try await request("POST", "/scheduled-runs/batch", body: BatchBody(operations: operations))
        }
        switch operation {
        case let .put(id, write):
            let body: ScheduledRunBody = try await request("PUT", "/scheduled-runs/\(try Self.segment(id))", body: write)
            return ScheduledRunChange(runs: [body.run], deletedIds: [])
        case let .delete(id, baseRevision):
            let body: DeletedBody = try await request("DELETE", "/scheduled-runs/\(try Self.segment(id))?baseRevision=\(baseRevision)")
            return ScheduledRunChange(runs: [], deletedIds: [body.deletedScheduledRunId])
        }
    }

    /// `POST /workouts/today`: the workouts that fit `date`.
    func todaySuggestions(date: String) async throws(PhoneAPIError) -> TodaySuggestions {
        try await request("POST", "/workouts/today", body: SuggestionBody(date: date))
    }

    /// `POST /plan/generate`. Without a token it is a dry run, which writes nothing. With the token of a dry run, the
    /// server stores that difference, or it answers with a conflict when the difference changed.
    func generatePlan(applyToken: String? = nil) async throws(PhoneAPIError) -> GeneratedPlan {
        try await request("POST", "/plan/generate", body: GenerateBody(applyToken: applyToken))
    }

    /// `GET /workouts/catalogue` and `GET /workouts`.
    func workoutLibrary() async throws(PhoneAPIError) -> (saved: ListAnswer<SavedWorkout>, templates: [WorkoutTemplate]) {
        let catalogue: CatalogueBody = try await request("GET", "/workouts/catalogue")
        let saved: SavedWorkoutsBody = try await request("GET", "/workouts")
        return (ListAnswer(saved.workouts, unreadableIds: saved.unreadableIds), catalogue.templates)
    }

    /// `GET /prepared-runs` as the server sends it. The watch decodes the runs and the routes itself.
    func preparedRunSet() async throws(PhoneAPIError) -> Data {
        let data = try await send("GET", "/prepared-runs", body: Optional<NoBody>.none)
        guard PreparedRunSetDocument(data) != nil else { throw .unavailable("Unexpected response") }
        return data
    }

    // MARK: JSON requests

    /// `GET /runs`. The runs of `incompleteIds` carry the mark ``RunRecord/isIncomplete``.
    func runs() async throws(PhoneAPIError) -> ListAnswer<RunRecord> {
        let body: RunsBody = try await request("GET", "/runs")
        let incomplete = Set(body.incompleteIds ?? [])
        return ListAnswer(body.runs, unreadableIds: body.unreadableIds).mapItems { run in
            var run = run
            run.isIncomplete = incomplete.contains(run.id) ? true : nil
            return run
        }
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

    /// `GET /records`.
    func records() async throws(PhoneAPIError) -> RecordsReport {
        try await request("GET", "/records")
    }

    /// `GET /fitness`.
    func fitness() async throws(PhoneAPIError) -> FitnessReport {
        try await request("GET", "/fitness")
    }

    /// `GET /prediction`.
    func prediction() async throws(PhoneAPIError) -> PredictionDocument {
        try await request("GET", "/prediction")
    }

    /// `GET /shoes`.
    func shoes() async throws(PhoneAPIError) -> ListAnswer<ShoeRecord> {
        let body: ShoesBody = try await request("GET", "/shoes")
        return ListAnswer(body.shoes, unreadableIds: body.unreadableIds)
    }

    /// `POST /shoes` with the brand, the model and the optional limit in one request. A repeat with the same `id` gives the stored shoe.
    func createShoe(_ shoe: NewShoe, id: String) async throws(PhoneAPIError) -> ShoeRecord {
        let created: ShoeBody = try await request("POST", "/shoes", body: Identified(id: id, content: shoe))
        return created.shoe
    }

    /// `PATCH /shoes/:id`.
    func updateShoe(id: String, patch: ShoePatch) async throws(PhoneAPIError) -> ShoeRecord {
        let body: ShoeBody = try await request("PATCH", "/shoes/\(try Self.segment(id))", body: patch)
        return body.shoe
    }

    /// `POST /routes`. A repeat with the same `id` gives the stored route.
    func createRoute(_ route: NewRoute, id: String) async throws(PhoneAPIError) -> RouteRecord {
        let body: RouteBody = try await request("POST", "/routes", body: Identified(id: id, content: route))
        return body.route
    }

    /// `GET /stretches`.
    func stretches() async throws(PhoneAPIError) -> ListAnswer<StretchRecord> {
        let body: StretchesBody = try await request("GET", "/stretches")
        return ListAnswer(body.stretches, unreadableIds: body.unreadableIds)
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

    /// `PATCH /settings` with only the time zone.
    func updateTimeZone(_ identifier: String) async throws(PhoneAPIError) -> SettingsRecord {
        let body: SettingsBody = try await request("PATCH", "/settings", body: TimeZonePatch(timeZone: identifier))
        return body.settings
    }

    /// `POST /imports/fit`.
    func importFit(filename: String, data: Data) async throws(PhoneAPIError) -> ImportReceipt {
        try await request("POST", "/imports/fit", body: FitUpload(
            filename: filename, fitBase64: data.base64EncodedString(), timeZone: TimeZone.current.identifier
        ))
    }

    /// `POST /runs/:id/trim` with an inclusive range on the original timeline. Returns the trimmed run.
    func trimRun(id: String, range: RunTrimRange) async throws(PhoneAPIError) -> RunDetail {
        try await request("POST", "/runs/\(try Self.segment(id))/trim", body: range)
    }

    /// `POST /runs/:id/restore`. Returns the run with its original samples.
    func restoreRun(id: String) async throws(PhoneAPIError) -> RunDetail {
        try await request("POST", "/runs/\(try Self.segment(id))/restore")
    }

    /// `GET /plan`. A runner without a plan gets `nil`.
    func plan() async throws(PhoneAPIError) -> TrainingPlan? {
        let document: TrainingPlanDocument = try await request("GET", "/plan")
        return document.plan
    }

    /// `PUT /plan`. Returns the stored plan.
    func savePlan(_ update: TrainingPlanUpdate) async throws(PhoneAPIError) -> TrainingPlan? {
        let document: TrainingPlanDocument = try await request("PUT", "/plan", body: update)
        return document.plan
    }

    /// `GET /account/sessions`.
    func accountSessions() async throws(PhoneAPIError) -> [AccountSession] {
        let document: AccountSessionsDocument = try await request("GET", "/account/sessions")
        return document.sessions
    }

    /// `DELETE /account/sessions/:id`. Returns the identifier of the revoked session.
    func revokeSession(id: String) async throws(PhoneAPIError) -> String {
        let response: RevokeSessionResponse = try await request("DELETE", "/account/sessions/\(try Self.segment(id))")
        return response.revokedSessionId
    }

    /// `GET /account/export`. Returns the archive bytes as the server sends them, after a check of the header.
    func exportAccount() async throws(PhoneAPIError) -> Data {
        let data = try await send("GET", "/account/export", body: Optional<NoBody>.none)
        do { _ = try JSONDecoder().decode(AccountExportHeader.self, from: data) } catch { throw .unavailable("Unexpected response") }
        return data
    }

    /// `GET /account/deletion`.
    func deletionStatus() async throws(PhoneAPIError) -> AccountDeletionStatus {
        try await request("GET", "/account/deletion")
    }

    /// `POST /account/deletion`. Schedules the deletion of the account.
    func scheduleDeletion() async throws(PhoneAPIError) -> AccountDeletionStatus {
        try await request("POST", "/account/deletion")
    }

    /// `DELETE /account/deletion`. Cancels a scheduled deletion.
    func cancelDeletion() async throws(PhoneAPIError) -> AccountDeletionStatus {
        try await request("DELETE", "/account/deletion")
    }

    /// A new route for `POST /routes`.
    struct NewRoute: Encodable, Hashable, Sendable {
        var name: String
        var distanceM: Double
        var elevationGainM: Double
        var shape: RouteShapeChoice
        var surfaceBreakdown: [BreakdownShare]
        var waytypeBreakdown: [BreakdownShare]
        var polyline: String
    }

    /// A new shoe for `POST /shoes`. Synthesized encoding leaves out a `nil` limit.
    struct NewShoe: Encodable, Hashable, Sendable { var brand: String; var model: String; var limitKm: Double? }

    /// The fields of a new item with the identifier of the phone next to them.
    private struct Identified<Content: Encodable & Sendable>: Encodable, Sendable {
        let id: String
        let content: Content

        private enum CodingKeys: String, CodingKey { case id }

        func encode(to encoder: any Encoder) throws {
            try content.encode(to: encoder)
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(id, forKey: .id)
        }
    }

    private struct FitUpload: Encodable { var filename: String; var fitBase64: String; var timeZone: String }
    private struct TimeZonePatch: Encodable { var timeZone: String }
    private struct ScheduledRunsBody: Decodable { var runs: [ScheduledRun]; var unreadableIds: [String]? }
    private struct ScheduledRunBody: Decodable { var run: ScheduledRun }
    private struct DeletedBody: Decodable { var deletedScheduledRunId: String }
    private struct BatchBody: Encodable { var operations: [ScheduledRunOperation] }
    private struct SuggestionBody: Encodable { var date: String }
    /// Synthesized encoding leaves out a `nil` token.
    private struct GenerateBody: Encodable { var applyToken: String? }
    private struct CatalogueBody: Decodable { var templates: [WorkoutTemplate] }
    private struct SavedWorkoutsBody: Decodable { var workouts: [SavedWorkout]; var unreadableIds: [String]? }
    private struct RunsBody: Decodable { var runs: [RunRecord]; var unreadableIds, incompleteIds: [String]? }
    private struct RunBody: Decodable { var run: RunRecord }
    private struct ShoesBody: Decodable { var shoes: [ShoeRecord]; var unreadableIds: [String]? }
    private struct ShoeBody: Decodable { var shoe: ShoeRecord }
    private struct RouteBody: Decodable { var route: RouteRecord }
    private struct RoutesBody: Decodable { var routes: [RouteRecord]; var unreadableIds: [String]? }
    private struct StretchesBody: Decodable { var stretches: [StretchRecord]; var unreadableIds: [String]? }
    private struct SettingsBody: Decodable { var settings: SettingsRecord }
    private struct ErrorBody: Decodable { var message: String?; var reason: String? }
    private struct NoBody: Encodable {}

    private func request<Response: Decodable>(_ method: String, _ path: String) async throws(PhoneAPIError) -> Response {
        try await request(method, path, body: Optional<NoBody>.none)
    }

    private func request<Body: Encodable, Response: Decodable>(
        _ method: String,
        _ path: String,
        body: Body?
    ) async throws(PhoneAPIError) -> Response {
        let data = try await send(method, path, body: body)
        do { return try JSONDecoder().decode(Response.self, from: data) } catch { throw .unavailable("Unexpected response") }
    }

    /// Sends one request and returns the body of a 2xx response. Another status throws its error.
    private func send<Body: Encodable>(_ method: String, _ path: String, body: Body?) async throws(PhoneAPIError) -> Data {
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
            return data
        case 400:
            let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
            if let refusal = body?.reason.flatMap(PlanRefusal.init(rawValue:)) { throw .refused(refusal) }
            throw .rejected(body?.message ?? "Request refused")
        case 401, 403: throw .unauthorized
        case 404: throw .notFound
        case 409: throw .conflict
        case 429: throw .rateLimited
        default: throw .unavailable("Server error \(http.statusCode)")
        }
    }

    /// Returns `id` as one path segment, or throws for an identifier that could change the path.
    ///
    /// The marks are those of `EntityId` in the contract. An identifier starts with a letter or a digit, so `..` is refused.
    private static func segment(_ id: String) throws(PhoneAPIError) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.~=,"))
        guard let first = id.unicodeScalars.first, CharacterSet.alphanumerics.contains(first), id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { throw .rejected("Invalid identifier") }
        return id
    }

    /// Maps a thrown error of the generated client. The client returns each documented status as an output,
    /// so a thrown error is a network failure or a body that does not decode.
    private static func classify(_ error: any Error) -> PhoneAPIError {
        .unavailable(error.localizedDescription)
    }
}
