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
    /// The action needs a passkey check of the session, or that check did not pass. The server did not do the action.
    case passkeyCheck(PasskeyCheckProblem)
    /// The phone stopped the request, so it says nothing about the server or the network.
    case cancelled

    /// `true` when the server can have the write of the request.
    var isUncertain: Bool {
        switch self {
        case .unavailable, .cancelled: true
        case .unauthorized, .notFound, .rejected, .refused, .conflict, .rateLimited, .passkeyCheck: false
        }
    }

    /// Maps the error of a request without an answer.
    init(withoutAnswer error: any Error) {
        self = isStoppedRequest(error) ? .cancelled : .unavailable(error.localizedDescription)
    }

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
        case let .passkeyCheck(problem): problem.message
        case .cancelled: "Stopped"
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

/// The answer of `GET /routes/:routeId/pack`.
enum RoutePackAnswer: Equatable, Sendable {
    /// A binary `LRP1` route pack with its optional server `ETag`.
    case pack(Data, etag: String?)
    /// The server matched `If-None-Match` (HTTP 304).
    case notModified(etag: String?)
    /// No route pack is available for this route or server (HTTP 204).
    case empty
}

/// The requests of the phone application.
///
/// The generated client of `LeveretAPI` sends the requests for prepared runs, run and route removal,
/// and the watch claim. The other requests use the Codable copies in `PhoneModels.swift` and
/// `LeveretCore`. These copies ignore an unknown key, and the generated types refuse it.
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
    /// The phone decodes the copy in `LeveretCore`, because that copy ignores an unknown key.
    func mapManifest() async throws(PhoneAPIError) -> MapTileManifest {
        try await request("GET", "/map/manifest")
    }

    /// `GET /routes/:id/pack`: the binary `LRP1` route pack for the watch.
    func routePack(id: String, ifNoneMatch: String? = nil) async throws(PhoneAPIError) -> RoutePackAnswer {
        let packClient = RoutePackClient(baseURL: baseURL, session: session, token: { token })
        let result: RoutePackFetchResult
        do {
            result = try await packClient.fetch(routeId: id, ifNoneMatch: ifNoneMatch, maxBytes: RoutePack.maximumBytes)
        } catch {
            throw Self.classify(error)
        }
        switch result {
        case let .ok(data, etag): return .pack(data, etag: etag)
        case let .notModified(etag): return .notModified(etag: etag)
        case .empty: return .empty
        case .unauthorized: throw .unauthorized
        case .notFound: throw .notFound
        case let .serverError(status): throw .unavailable("Server error \(status)")
        }
    }

    /// `POST /auth/watch/claim` with the code that the watch shows.
    func claimWatch(code: String) async throws(PhoneAPIError) -> ClaimedWatch {
        let output: Operations.Auth_watchClaim.Output
        do {
            output = try await client.auth_watchClaim(.init(body: .json(.init(code: code))))
        } catch {
            throw Self.classify(error)
        }
        switch output {
        case let .ok(response):
            guard case let .json(body) = response.body else { throw .unavailable("Unexpected body") }
            return ClaimedWatch(deviceId: body.deviceId, deviceLabel: body.deviceLabel, expiresAt: body.expiresAt)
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

    /// `PATCH /routes/:id` or `PATCH /stretches/:id` with a name. An item with another change number than `baseChangeSeq` conflicts.
    func rename(_ item: NamedItem, to name: String, baseChangeSeq: Int) async throws(PhoneAPIError) -> NamedItem {
        let patch = NamePatch(name: name, baseChangeSeq: baseChangeSeq)
        switch item {
        case let .route(route):
            let body: RouteBody = try await request("PATCH", "/routes/\(try Self.segment(route.id))", body: patch)
            return .route(body.route)
        case let .stretch(stretch):
            let body: StretchBody = try await request("PATCH", "/stretches/\(try Self.segment(stretch.id))", body: patch)
            // This answer does not name the attempts that the server could not read.
            var renamed = body.stretch
            renamed.isIncomplete = stretch.isIncomplete
            return .stretch(renamed)
        }
    }

    /// `DELETE /stretches/:id`. A stretch with another change number than `baseChangeSeq` conflicts.
    func deleteStretch(id: String, baseChangeSeq: Int) async throws(PhoneAPIError) {
        let _: DeletedStretchBody = try await request("DELETE", "/stretches/\(try Self.segment(id))?baseChangeSeq=\(baseChangeSeq)")
    }

    /// `GET /stretches`. The stretches of `incompleteIds` carry the mark ``StretchRecord/isIncomplete``.
    func stretches() async throws(PhoneAPIError) -> ListAnswer<StretchRecord> {
        let body: StretchesBody = try await request("GET", "/stretches")
        let incomplete = Set(body.incompleteIds ?? [])
        return ListAnswer(body.stretches, unreadableIds: body.unreadableIds).mapItems { stretch in
            var stretch = stretch
            stretch.isIncomplete = incomplete.contains(stretch.id) ? true : nil
            return stretch
        }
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

    /// Sets the kept range of a run: `POST /runs/:id/trim` with an inclusive range on the original timeline, or
    /// `POST /runs/:id/restore` for `nil`. A run with another change number than `baseChangeSeq` conflicts.
    func setRange(_ range: RunTrimRange?, ofRun id: String, baseChangeSeq: Int) async throws(PhoneAPIError) -> RunDetail {
        let path = "/runs/\(try Self.segment(id))"
        guard let range else { return try await request("POST", "\(path)/restore?baseChangeSeq=\(baseChangeSeq)") }
        return try await request("POST", "\(path)/trim", body: TrimBody(
            startSec: range.startSec, endSec: range.endSec, baseChangeSeq: baseChangeSeq
        ))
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

    /// `GET /account/export/archives`.
    func exportArchives() async throws(PhoneAPIError) -> ExportArchives {
        try await request("GET", "/account/export/archives")
    }

    /// Downloads a file to `part` and returns the name that the server gives it. An archive without its last record is
    /// incomplete, because the server breaks the connection when it cannot read a file.
    func download(_ item: DownloadItem, with transfer: FileTransfer, to part: URL) async throws(PhoneAPIError) -> String {
        let path = switch item {
        case let .recording(runId): "/runs/\(try Self.segment(runId))/export"
        case let .archive(archive): "/account/export/files?archive=\(archive.index)"
        }
        var urlRequest = try authorized("GET", path)
        urlRequest.setValue("*/*", forHTTPHeaderField: "Accept")
        let answer: FileTransfer.Answer
        do { answer = try await transfer.run(urlRequest, session: session, to: part) } catch { throw PhoneAPIError(withoutAnswer: error) }
        try Self.check(answer.status, body: answer.errorBody)
        switch item {
        case .recording:
            return Self.filename(answer.filename) ?? "recording"
        case let .archive(archive):
            guard ZipEnd.isPresent(in: part) else { throw .unavailable("Archive incomplete") }
            return Self.filename(answer.filename) ?? "leveret-recordings-\(archive.index + 1).zip"
        }
    }

    /// The last part of a filename of the server, or `nil` for a name that is not safe on disk.
    static func filename(_ name: String?) -> String? {
        guard let last = name?.split(whereSeparator: { "/\\:".contains($0) }).last, !last.hasPrefix("."), last.utf8.count <= 200 else { return nil }
        return String(last)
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
        /// `nil` for an unknown climb. Synthesized encoding leaves it out.
        var elevationGainM: Double?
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
    private struct TrimBody: Encodable { var startSec: Int; var endSec: Int; var baseChangeSeq: Int }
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
    private struct NamePatch: Encodable { var name: String; var baseChangeSeq: Int }
    private struct StretchBody: Decodable { var stretch: StretchRecord }
    private struct DeletedStretchBody: Decodable { var deletedStretchId: String }
    private struct StretchesBody: Decodable { var stretches: [StretchRecord]; var unreadableIds, incompleteIds: [String]? }
    private struct SettingsBody: Decodable { var settings: SettingsRecord }
    private struct ErrorBody: Decodable { var message: String?; var reason: String? }
    private struct ErrorTag: Decodable {
        /// The `_tag` of `PasskeyCheckRequired` in `packages/contract/src/Errors.ts`.
        static let passkeyCheckRequired = "@leveret/contract/PasskeyCheckRequired"

        var _tag: String
    }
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
        var urlRequest = try authorized(method, path)
        if let body {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
            do { urlRequest.httpBody = try JSONEncoder().encode(body) } catch { throw .rejected("Request not encodable") }
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: urlRequest)
        } catch {
            throw PhoneAPIError(withoutAnswer: error)
        }
        guard let http = response as? HTTPURLResponse else { throw .unavailable("Not an HTTP response") }
        try Self.check(http.statusCode, body: data)
        return data
    }

    /// A request with the token of the session.
    private func authorized(_ method: String, _ path: String) throws(PhoneAPIError) -> URLRequest {
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        guard let url = URL(string: base + path) else { throw .unavailable("Invalid server address") }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return urlRequest
    }

    /// Throws the error of a status that is not 2xx.
    private static func check(_ status: Int, body: Data) throws(PhoneAPIError) {
        switch status {
        case 200..<300: return
        case 400:
            let body = try? JSONDecoder().decode(ErrorBody.self, from: body)
            if let refusal = body?.reason.flatMap(PlanRefusal.init(rawValue:)) { throw .refused(refusal) }
            throw .rejected(body?.message ?? "Request refused")
        case 403 where (try? JSONDecoder().decode(ErrorTag.self, from: body))?._tag == ErrorTag.passkeyCheckRequired:
            throw .passkeyCheck(.required)
        case 401, 403: throw .unauthorized
        case 404: throw .notFound
        case 409: throw .conflict
        case 429: throw .rateLimited
        default: throw .unavailable("Server error \(status)")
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
    /// so a thrown error is a network failure, a stopped request or a body that does not decode.
    private static func classify(_ error: any Error) -> PhoneAPIError {
        PhoneAPIError(withoutAnswer: error)
    }
}
