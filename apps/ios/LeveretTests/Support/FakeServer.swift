import Foundation
import LeveretAPI
import LeveretCore
@testable import Leveret

/// The data of one account on the fake server.
struct FakeAccount {
    var runs: [RunRecord] = []
    var details: [String: RunDetail] = [:]
    var scheduled: [ScheduledRun] = []
    /// The scheduled runs that a client deleted. The server accepts no write for them.
    var deletedScheduled: Set<String> = []
    var routes: [RouteRecord] = []
    /// Optional explicit hashes for `GET /prepared-runs`, by route identifier.
    var routeHashes: [String: String] = [:]
    /// Binary `LRP1` route packs served by `GET /routes/:routeId/pack`, by route identifier. Absent routes answer 204.
    var routePacks: [String: (data: Data, etag: String)] = [:]
    /// The `tilesetId` reported by `GET /map/manifest`.
    var mapTilesetId = "tiles-1"
    var shoes: [ShoeRecord] = []
    var stretches: [StretchRecord] = []
    var workouts: [SavedWorkout] = []
    /// The items that the server stores and cannot read. Each list leaves them out and names them.
    var unreadable: Set<String> = []
    /// The best powers of a run that the server stores and cannot read, by run and duration. Only the list names such a run.
    var unreadablePowers: [String: Set<Int>] = [:]
    /// The workout steps of a run that the server stores and cannot read, by run and index.
    var unreadableSteps: [String: Set<Int>] = [:]
    /// The stretches with an attempt that the server stores and cannot read.
    var incompleteStretches: [String] = []
    /// The identifiers of deleted routes. The server never uses one again.
    var deletedRoutes: Set<String> = []
    var settings: SettingsRecord = .defaults
    var cpWatts: Double = 280
    /// The change number of the store in the totals, or `nil` as on an older server.
    var storeSeq: Int? = 1
    var archives: [ExportArchive] = []
    /// The day of the newest run in the fitness series.
    var fitnessDay = Sample.today
    /// The active power source, or `nil` as on an older server.
    var powerSource: RunPowerSource?
    var plan: TrainingPlan?
    /// The runs that the rules of the server give for the goal race.
    var generated: [ScheduledRun] = []
    /// The reason that the server makes no plan.
    var planRefusal: PlanRefusal?
    var prediction = PredictionDocument(refusal: .noCp)
    var candidates: [WorkoutCandidate] = []
    /// The active sessions of the account.
    var sessions: [AccountSession] = []
    /// The time of the scheduled deletion.
    var deletionDate: String?

    /// The difference between the scheduled runs and the runs of the rules. A generation touches only its own runs without a lock.
    var planChange: (added: [ScheduledRun], changed: [(before: ScheduledRun, after: ScheduledRun)], removed: [ScheduledRun]) {
        let own = scheduled.filter { $0.origin == .plan && !$0.isLocked }
        let removed = own.filter { run in !generated.contains { $0.id == run.id } }
        let changed = own.compactMap { before in
            generated.first { $0.id == before.id && ($0.date != before.date || $0.workout != before.workout) }.map { (before: before, after: $0) }
        }
        let taken = Set(scheduled.filter { run in !removed.contains { $0.id == run.id } }.map(\.date))
        let added = generated.filter { run in !taken.contains(run.date) && !scheduled.contains { $0.id == run.id } }
        return (added, changed, removed)
    }

    /// The prediction for the present goal race and critical power.
    var servedPrediction: PredictionDocument {
        var document = prediction
        document.goalRace = plan?.goalRace
        if plan?.goalRace == nil { (document.goal, document.target) = (nil, nil) }
        if settings.cpMode == .manual { (document.cpWatts, document.cpSource) = (settings.manualCpWatts, .manual) }
        return document
    }

    /// The critical power behind the targets of the prepared runs, with its source.
    var targetCp: CriticalPowerInUse {
        if settings.cpMode == .manual, let watts = settings.manualCpWatts {
            return CriticalPowerInUse(watts: watts, source: settings.manualCpSource?.measured)
        }
        return CriticalPowerInUse(watts: cpWatts, source: powerSource?.measured)
    }

    /// The run as the server can send it.
    func served(_ run: RunRecord) -> RunRecord {
        var run = run
        run.bestPowers.removeAll { unreadablePowers[run.id]?.contains($0.durationSec) == true }
        return run
    }

    /// The unreadable runs as the totals name them, or `nil` without one.
    var unreadableTotals: [String]? {
        let ids = runs.map(\.id).filter(unreadable.contains)
        return ids.isEmpty ? nil : ids
    }

    /// The runs of the list that lack a best power or a step.
    var incompleteIds: [String] {
        runs.map(\.id).filter { !unreadable.contains($0) && (unreadablePowers[$0] != nil || unreadableSteps[$0] != nil) }
    }

    /// The token of the present difference. A change of the plan or of a run gives another one.
    var planToken: String {
        "plan-\(plan?.revision ?? 0)-" + scheduled.map { "\($0.id).\($0.revision)" }.joined(separator: "-")
    }
}

/// A request as the fake server received it.
struct FakeRequest: Sendable {
    let method: String
    let path: String
    /// The values after the question mark.
    var query: [String: String] = [:]
    let token: String?
    var ifNoneMatch: String? = nil
    let body: Data

    var key: String { "\(method) \(path)" }
}

/// The API in memory, with the revision rules of the real server for the scheduled runs.
///
/// A key names requests as `GET /runs`. A key that ends with `/` stands for each path that starts with it.
@MainActor
final class FakeServer: HTTPSending {
    /// A failure that the server gives in place of its answer.
    enum Failure {
        case status(Int)
        /// An error with a body.
        case answer(Int, String)
        /// The server stores the write, and the phone gets no answer.
        case answerLost
    }

    let baseURL: URL
    var accounts: [String: FakeAccount] = [:]
    /// The account of each session token.
    var tokens: [String: String] = [:]
    /// The account of the next passkey sign-in.
    var passkeyAccount = "a"
    var isOffline = false
    var failures: [String: Failure] = [:]
    /// The stored answers that the server gives in place of its own, by key.
    var storedAnswers: [String: Data] = [:]
    /// The headers of the answers, by key.
    var headers: [String: [String: String]] = [:]
    /// The keys whose answer waits after its first half, until ``release(_:)``.
    var splits: Set<String> = []
    /// The keys of ``splits`` whose connection breaks after the first half.
    var breaks: Set<String> = []
    /// `true` when the sensitive actions need a passkey check of the session. An older server needs none.
    var needsPasskeyChecks = false
    /// The session tokens with a passkey check.
    private(set) var checkedTokens: Set<String> = []
    /// The options of a passkey check, without the challenge identifier.
    var checkOptions = #"{"challenge":"AAAA","rpId":"leveret.run","userVerification":"required","allowCredentials":[{"id":"AQ","type":"public-key"}]}"#
    /// The changes of another client after the next answer for a key.
    var changesAfter: [String: @MainActor () -> Void] = [:]
    private(set) var requests: [FakeRequest] = []
    private var signIns = 0
    /// The number of answers with the prepared runs. A later answer has a later time, as on the real server.
    private var preparedAnswers = 0
    /// The keys whose next answer waits. The server computes the answer before it waits.
    private var holds: Set<String> = []
    private var waiting: [String: CheckedContinuation<Void, Never>] = [:]

    private static var servers: [String: FakeServer] = [:]

    init() throws {
        let host = "\(UUID().uuidString.lowercased()).test"
        guard let url = URL(string: "https://\(host)") else { throw URLError(.badURL) }
        baseURL = url
        Self.servers[host] = self
    }

    func stop() {
        if let host = baseURL.host() { Self.servers[host] = nil }
        waiting.values.forEach { $0.resume() }
        waiting = [:]
    }

    /// A URL session whose requests all go to the fake server of their host.
    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FakeServerProtocol.self]
        return URLSession(configuration: configuration)
    }

    static func server(host: String) -> FakeServer? { servers[host] }

    // MARK: Control

    func count(_ key: String) -> Int { requests.count { Self.matches(key, $0.key) } }

    /// Holds the next answer for `key` until ``release(_:)``.
    func hold(_ key: String) { holds.insert(key) }

    /// Waits until the server holds an answer for `key`.
    func holding(_ key: String) async throws { try await eventually("a held \(key)") { self.waiting[key] != nil } }

    /// Waits between the two halves of a split answer.
    fileprivate func pause(_ key: String) async { await withCheckedContinuation { waiting[key] = $0 } }

    func release(_ key: String) { waiting.removeValue(forKey: key)?.resume() }

    private static func matches(_ key: String, _ request: String) -> Bool {
        key.hasSuffix("/") ? request.hasPrefix(key) : request == key
    }

    // MARK: Requests

    nonisolated func send(_ request: URLRequest) async throws -> (Data, Int) {
        try await answer(FakeRequest(request))
    }

    func answer(_ request: FakeRequest) async throws -> (Data, Int) {
        requests.append(request)
        if isOffline { throw URLError(.notConnectedToInternet) }
        let failure = failures.first { Self.matches($0.key, request.key) }?.value
        if case let .status(status) = failure { return (Data("{}".utf8), status) }
        if case let .answer(status, body) = failure { return (Data(body.utf8), status) }
        if needsPasskeyChecks, Self.sensitiveKeys.contains(request.key), let token = request.token, tokens[token] != nil, !checkedTokens.contains(token) {
            return try await delivered((Data(Self.checkRequired.utf8), 403), request)
        }
        let stored = storedAnswers.first { Self.matches($0.key, request.key) }?.value
        let answer = try stored.map { ($0, 200) } ?? respond(to: request)
        changesAfter.removeValue(forKey: request.key)?()
        let delivered = try await delivered(answer, request)
        if case .answerLost = failure { throw URLError(.networkConnectionLost) }
        return delivered
    }

    /// The answer after the hold of its key.
    private func delivered(_ answer: (Data, Int), _ request: FakeRequest) async throws -> (Data, Int) {
        if let key = holds.first(where: { Self.matches($0, request.key) }) {
            holds.remove(key)
            await withCheckedContinuation { waiting[key] = $0 }
        }
        return answer
    }

    private static let noCounts = AccountDeletionCounts(runs: 0, routes: 0, stretches: 0, shoes: 0, sessions: 1)

    /// The error body of an action that needs a passkey check.
    static let checkRequired = #"{"_tag":"@leveret/contract/PasskeyCheckRequired","message":"This action needs a new passkey check."}"#
    private static let sensitiveKeys: Set<String> = ["GET /account/export", "GET /account/export/files", "POST /account/deletion"]

    private func respond(to request: FakeRequest) throws -> (Data, Int) {
        switch request.key {
        case "POST /auth/passkey/login/options":
            return (Data(#"{"challengeId":"c1","options":{"challenge":"AAAA","rpId":"leveret.run"}}"#.utf8), 200)
        case "POST /auth/passkey/login/verify":
            signIns += 1
            let token = "passkey-\(passkeyAccount)-\(signIns)"
            tokens[token] = passkeyAccount
            return try json(AuthSession(userId: passkeyAccount, deviceId: "phone", sessionToken: token, expiresAt: 1_900_000_000_000))
        case "POST /auth/logout":
            if let token = request.token { tokens[token] = nil }
            return (Data("{}".utf8), 200)
        default: break
        }
        guard let token = request.token, let user = tokens[token], var account = accounts[user] else { return (Data("{}".utf8), 401) }
        let answer = try respond(to: request, user: user, account: &account)
        accounts[user] = account
        return answer
    }

    private func respond(to request: FakeRequest, user: String, account: inout FakeAccount) throws -> (Data, Int) {
        let id = String(request.path.split(separator: "/").dropFirst().first ?? "")
        switch request.key {
        case "POST /auth/passkey/check/options": return (Data(#"{"challengeId":"check-1","options":\#(checkOptions)}"#.utf8), 200)
        case "POST /auth/passkey/check/verify":
            if let token = request.token { checkedTokens.insert(token) }
            return (Data(#"{"ok":true}"#.utf8), 200)
        case "GET /auth/session": return try json(SessionInfo(userId: user, deviceId: "phone", expiresAt: 1_900_000_000_000))
        case "GET /runs": return try list("runs", account.runs.map(account.served), account, incompleteIds: account.incompleteIds)
        case "GET /runs/next":
            return try json(NextAnswer(runs: account.scheduled.filter { $0.status == .planned && !account.unreadable.contains($0.id) }.map {
                .init(id: "sr.\($0.id).\($0.revision)", name: $0.name, date: $0.date)
            }))
        case "GET /prepared-runs":
            preparedAnswers += 1
            let routes = account.routes.filter { !account.unreadable.contains($0.id) }.map {
                PreparedAnswer.Route(id: $0.id, hash: account.routeHashes[$0.id] ?? "hash-\($0.id)", name: $0.name, distanceM: $0.distanceM, polyline: $0.polyline)
            }
            let cp = account.targetCp
            return try json(PreparedAnswer(generatedAt: 1_797_930_000_000 + preparedAnswers, today: Sample.today, cpWatts: cp.watts, cpSource: cp.source, runs: account.scheduled.filter {
                $0.status == .planned && !account.unreadable.contains($0.id)
            }.map { run in
                let route = routes.first { $0.id == run.routeId }
                return .init(
                    id: "sr.\(run.id).\(run.revision)", scheduledRunId: run.id, name: run.name, date: run.date, family: "easy", routeId: route?.id,
                    routeHash: route?.hash
                )
            }, routes: routes))
        case "GET /prediction": return try json(account.servedPrediction)
        case "POST /workouts/today":
            let date = try JSONDecoder().decode(DayBody.self, from: request.body).date
            return try json(TodaySuggestions(date: date, candidates: account.candidates))
        case "POST /plan/generate": return try generatePlan(request, account: &account)
        case "GET /fitness":
            let lost = account.unreadableTotals
            let load = account.runs.reduce(0) { $0 + Double($1.durationSec) / 60 }
            return try json(FitnessReport(
                latestCpWatts: account.cpWatts, powerSource: account.powerSource, series: [FitnessPoint(date: account.fitnessDay, load: load, fitness: 40, fatigue: 50, form: -10)], cpHistory: [],
                unreadableIds: lost, unreadableCpIds: lost, changeSeq: account.storeSeq
            ))
        case "GET /records": return try json(RecordsReport(
            year: 2026, distances: [DistanceRecordSet(distanceM: 5000, allTime: [], currentYear: [], unreadableIds: account.unreadableTotals)],
            unreadableIds: account.unreadableTotals, changeSeq: account.storeSeq
        ))
        case "GET /shoes": return try list("shoes", account.shoes, account)
        case "POST /shoes":
            let new = try JSONDecoder().decode(ShoeBody.self, from: request.body)
            let shoe = ShoeRecord(
                id: new.id ?? UUID().uuidString, brand: new.brand, model: new.model, customName: nil, startingKm: 0, limitKm: new.limitKm,
                loggedKm: 0, defaultFamilies: [], retiredAt: nil, changeSeq: 1
            )
            if let stored = account.shoes.first(where: { $0.id == shoe.id }) {
                return stored == shoe ? try json(["shoe": stored]) : (Data("{}".utf8), 409)
            }
            account.shoes.append(shoe)
            return try json(["shoe": shoe])
        case "POST /routes":
            let new = try JSONDecoder().decode(NewRouteBody.self, from: request.body)
            let route = RouteRecord(
                id: new.id ?? UUID().uuidString, name: new.name, distanceM: new.distanceM, elevationGainM: new.elevationGainM, shape: new.shape,
                surfaceBreakdown: [], waytypeBreakdown: [], polyline: new.polyline, changeSeq: 1
            )
            if let stored = account.routes.first(where: { $0.id == route.id }) {
                return stored == route ? try json(["route": stored]) : (Data("{}".utf8), 409)
            }
            guard !account.deletedRoutes.contains(route.id) else { return (Data("{}".utf8), 409) }
            account.routes.append(route)
            return try json(["route": route])
        case "GET /stretches": return try list("stretches", account.stretches, account, incompleteIds: account.incompleteStretches)
        case "GET /routes": return try list("routes", account.routes, account)
        case "GET /settings": return try json(["settings": account.settings])
        case "PATCH /settings":
            let patch = try JSONDecoder().decode(SettingsBody.self, from: request.body)
            let before = account.settings
            if let zone = patch.timeZone { account.settings.timeZone = zone }
            if let unit = patch.distanceUnit { account.settings.distanceUnit = unit }
            if let display = patch.powerDisplay { account.settings.powerDisplay = display }
            if let unit = patch.tempUnit { account.settings.tempUnit = unit }
            if let seconds = patch.powerSmoothingSec { account.settings.powerSmoothingSec = seconds }
            if let pauses = patch.autoPauseEasy { account.settings.autoPauseEasy = pauses }
            // The mode of the power source goes first, so a new manual value gets the source that is active after it.
            if let mode = patch.powerSourceMode {
                account.settings.powerSourceMode = mode
                account.powerSource = RunPowerSource(rawValue: mode.rawValue) ?? account.powerSource
            }
            if let mode = patch.cpMode { account.settings.cpMode = mode }
            if let watts = patch.manualCpWatts { account.settings.manualCpWatts = watts }
            if account.settings.manualCpWatts != nil {
                let isNew = patch.manualCpWatts.map { $0 != before.manualCpWatts || before.cpMode != .manual } ?? false
                let kept = before.manualCpSource ?? (patch.cpMode == .manual ? account.powerSource : nil)
                account.settings.manualCpSource = patch.manualCpSource ?? (isNew ? account.powerSource : kept)
            }
            // Another number conflicts, unless the settings already hold the values. A change of only the zone keeps the number.
            if let base = patch.baseChangeSeq, base != before.changeSeq {
                guard account.settings == before else {
                    account.settings = before
                    return (Data("{}".utf8), 409)
                }
            } else if patch.changesValues {
                account.settings.changeSeq += 1
            }
            return try json(["settings": account.settings])
        case "GET /plan": return try json(TrainingPlanDocument(plan: account.plan))
        case "PUT /plan":
            let body = try JSONDecoder().decode(PlanBody.self, from: request.body)
            // The base 0 writes only without a plan. A repeat of the stored plan changes nothing.
            if let plan = account.plan, plan.goalRace == body.goalRace, plan.blockWeeks == body.blockWeeks, plan.adaptations == body.adaptations {
                return try json(TrainingPlanDocument(plan: plan))
            }
            guard body.baseRevision == nil || body.baseRevision == account.plan?.revision ?? 0 else { return (Data("{}".utf8), 409) }
            account.plan = TrainingPlan(
                goalRace: body.goalRace, blockWeeks: body.blockWeeks, adaptations: body.adaptations, updatedAt: 2, changeSeq: 2,
                revision: (account.plan?.revision ?? 0) + 1, generation: account.plan?.generation.map { _ in PlanGeneration(stale: true) }
            )
            return try json(TrainingPlanDocument(plan: account.plan))
        case "GET /workouts": return try list("workouts", account.workouts, account)
        case "GET /workouts/catalogue": return (Data(#"{"templates":[]}"#.utf8), 200)
        case "GET /account/sessions": return try json(AccountSessionsDocument(sessions: account.sessions))
        case "GET /account/export": return (Data(#"{"version":1,"exportedAt":"2026-12-22T09:00:00.000Z","secret":"\#(user)"}"#.utf8), 200)
        case "GET /account/deletion": return try json(AccountDeletionStatus(scheduledFor: account.deletionDate, counts: Self.noCounts))
        case "POST /account/deletion":
            account.deletionDate = "2027-01-05T09:00:00.000Z"
            return try json(AccountDeletionStatus(scheduledFor: account.deletionDate, counts: Self.noCounts))
        case "GET /account/export/archives": return try json(ExportArchives(archives: account.archives))
        case "GET /map/manifest":
            return try json(MapTileManifest(available: true, labels: false, tileUrlTemplate: nil, minZoom: 0, maxZoom: 15, bounds: nil, tilesetId: account.mapTilesetId))
        case "GET /scheduled-runs":
            let (from, to) = (request.query["from"] ?? "", request.query["to"] ?? "9999")
            return try list("runs", account.scheduled.filter { from <= $0.date && $0.date <= to }, account)
        case "POST /scheduled-runs/batch":
            let batch = try JSONDecoder().decode(Batch.self, from: request.body)
            // The server takes each operation of a batch or none.
            var changed = account
            var runs: [ScheduledRun] = []
            var deleted: [String] = []
            for operation in batch.operations {
                switch Self.apply(operation, to: &changed) {
                case let .stored(run): runs.append(run)
                case .deleted: deleted.append(operation.id)
                case .conflict: return (Data("{}".utf8), 409)
                }
            }
            account = changed
            return try json(BatchAnswer(runs: runs, deletedIds: deleted))
        default: break
        }
        switch (request.method, request.path.split(separator: "/").first ?? "") {
        case ("GET", "routes") where request.path.hasSuffix("/pack"):
            guard account.routes.contains(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            guard let pack = account.routePacks[id] else { return (Data(), 204) }
            headers[request.key] = ["Content-Type": "application/vnd.leveret.route-pack", "ETag": pack.etag]
            if request.ifNoneMatch == pack.etag { return (Data(), 304) }
            return (pack.data, 200)
        case ("GET", "runs"):
            guard var detail = account.details[id] else { return (Data("{}".utf8), 404) }
            detail.run = account.served(detail.run)
            detail.stepResults.removeAll { account.unreadableSteps[id]?.contains($0.stepIndex) == true }
            return try json(detail)
        case ("PATCH", "runs"):
            guard let index = account.runs.firstIndex(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            let edit = try JSONDecoder().decode(RunBody.self, from: request.body)
            guard edit.baseChangeSeq == nil || edit.baseChangeSeq == account.runs[index].changeSeq else { return (Data("{}".utf8), 409) }
            if let title = edit.title { account.runs[index].title = title }
            if let note = edit.note { account.runs[index].note = note }
            if edit.hasEffort { account.runs[index].effort = edit.effort }
            if let source = edit.powerSource { account.runs[index].powerSource = source }
            if let isRace = edit.isRace {
                account.runs[index].isRace = isRace
                account.runs[index].raceMark = account.runs[index].raceMark.map { _ in .chosen }
                account.prediction.goal?.rangeSource = isRace ? .ownRaces : .published
            }
            // The goal race of this server is on no day of a run.
            if edit.raceMark == .automatic { (account.runs[index].isRace, account.runs[index].raceMark) = (false, .automatic) }
            account.runs[index].changeSeq += 1
            account.details[id]?.run = account.runs[index]
            return try json(["run": account.served(account.runs[index])])
        case ("POST", "runs"):
            guard var detail = account.details[id], let index = account.runs.firstIndex(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            let trim = request.path.hasSuffix("/trim") ? try JSONDecoder().decode(TrimBody.self, from: request.body) : nil
            let base = trim?.baseChangeSeq ?? request.query["baseChangeSeq"].flatMap(Int.init)
            guard base == nil || base == account.runs[index].changeSeq else { return (Data("{}".utf8), 409) }
            detail.trim = trim.map { RunTrimRange(startSec: $0.startSec, endSec: $0.endSec) }
            detail.canRestore = trim != nil
            detail.run = account.runs[index]
            detail.run.durationSec = trim.map { $0.endSec - $0.startSec } ?? detail.columns.elapsedSec.count - 1
            detail.run.changeSeq += 1
            account.details[id] = detail
            account.runs[index] = detail.run
            return try json(detail)
        case ("PUT", "scheduled-runs"):
            let write = try JSONDecoder().decode(Batch.Write.self, from: request.body)
            guard case let .stored(run) = Self.apply(.init(type: "put", id: id, run: write), to: &account) else { return (Data("{}".utf8), 409) }
            return try json(["run": run])
        case ("PATCH", "routes"):
            guard let index = account.routes.firstIndex(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            let edit = try JSONDecoder().decode(NameBody.self, from: request.body)
            if edit.name != account.routes[index].name {
                guard edit.baseChangeSeq == account.routes[index].changeSeq else { return (Data("{}".utf8), 409) }
                account.routes[index].name = edit.name
                account.routes[index].changeSeq += 1
            }
            return try json(["route": account.routes[index]])
        case ("PATCH", "stretches"):
            guard let index = account.stretches.firstIndex(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            let edit = try JSONDecoder().decode(NameBody.self, from: request.body)
            if edit.name != account.stretches[index].name {
                guard edit.baseChangeSeq == account.stretches[index].changeSeq else { return (Data("{}".utf8), 409) }
                account.stretches[index].name = edit.name
                account.stretches[index].changeSeq += 1
            }
            return try json(["stretch": account.stretches[index]])
        case ("DELETE", "account"):
            let id = String(request.path.split(separator: "/").last ?? "")
            guard account.sessions.contains(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            account.sessions.removeAll { $0.id == id }
            return (Data(#"{"version":1,"revokedSessionId":"\#(id)"}"#.utf8), 200)
        case ("DELETE", "stretches"):
            guard let stored = account.stretches.first(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            guard request.query["baseChangeSeq"] == "\(stored.changeSeq)" else { return (Data("{}".utf8), 409) }
            account.stretches.removeAll { $0.id == id }
            return (Data(#"{"version":1,"deletedStretchId":"\#(id)","changeSeq":2}"#.utf8), 200)
        case ("DELETE", "routes"):
            guard account.routes.contains(where: { $0.id == id }) else { return (Data("{}".utf8), 404) }
            account.routes.removeAll { $0.id == id }
            account.deletedRoutes.insert(id)
            for index in account.scheduled.indices where account.scheduled[index].routeId == id {
                account.scheduled[index].routeId = nil
                account.scheduled[index].revision += 1
            }
            return (Data(#"{"version":1,"deletedRouteId":"\#(id)","changeSeq":2}"#.utf8), 200)
        default: return (Data("{}".utf8), 404)
        }
    }

    /// The dry run and the write of a plan. The server stores a difference only with the token of that difference.
    private func generatePlan(_ request: FakeRequest, account: inout FakeAccount) throws -> (Data, Int) {
        if let reason = account.planRefusal { return (Data(#"{"reason":"\#(reason.rawValue)"}"#.utf8), 400) }
        guard var plan = account.plan else { return (Data(#"{"reason":"no-goal"}"#.utf8), 400) }
        let token = try JSONDecoder().decode(GenerateBody.self, from: request.body).applyToken
        guard token == nil || token == account.planToken else { return (Data("{}".utf8), 409) }
        let change = account.planChange
        let present = account.planToken
        plan.generation = PlanGeneration(stale: false)
        if token != nil {
            plan.revision = (plan.revision ?? 0) + 1
            account.plan = plan
            account.scheduled.removeAll { run in change.removed.contains { $0.id == run.id } }
            for (before, after) in change.changed {
                guard let index = account.scheduled.firstIndex(where: { $0.id == before.id }) else { continue }
                account.scheduled[index] = after
                account.scheduled[index].revision = before.revision + 1
            }
            account.scheduled += change.added
        }
        let line = { (run: ScheduledRun) in PlanRun(id: run.id, date: run.date, name: run.name) }
        return try json(GeneratedPlan(
            applied: token != nil, applyToken: present, weeks: [], added: change.added.map(line),
            changed: change.changed.map { PlanRunChange(before: line($0.before), after: line($0.after)) }, removed: change.removed.map(line), plan: plan
        ))
    }

    private struct DayBody: Decodable { let date: String }
    private struct SettingsBody: Decodable {
        let distanceUnit: DistanceUnitChoice?
        let powerDisplay: SettingsRecord.PowerDisplay?
        let tempUnit: SettingsRecord.TempUnit?
        let powerSmoothingSec: Double?
        let autoPauseEasy: Bool?
        let timeZone: String?
        let baseChangeSeq: Int?
        let cpMode: SettingsRecord.CpMode?
        let manualCpWatts: Double?
        let manualCpSource: RunPowerSource?
        let powerSourceMode: SettingsRecord.PowerSourceMode?

        var changesValues: Bool {
            distanceUnit != nil || powerDisplay != nil || tempUnit != nil || powerSmoothingSec != nil || autoPauseEasy != nil
                || cpMode != nil || manualCpWatts != nil || manualCpSource != nil || powerSourceMode != nil
        }
    }
    private struct PlanBody: Decodable {
        let goalRace: GoalRace?
        let blockWeeks: [PlanBlockWeek]
        let adaptations: [PlanAdaptation]
        let baseRevision: Int?
    }

    private struct GenerateBody: Decodable { let applyToken: String? }
    private struct NameBody: Decodable { let name: String; let baseChangeSeq: Int }
    private struct TrimBody: Decodable { let startSec, endSec: Int; let baseChangeSeq: Int? }
    private struct RunBody: Decodable {
        let title, note: String?
        let effort: Int?
        /// `true` also for `null`, which removes the rating.
        let hasEffort: Bool
        let powerSource: RunPowerSource?
        let isRace: Bool?
        let raceMark: RaceMark?
        let baseChangeSeq: Int?

        private enum CodingKeys: String, CodingKey { case title, note, effort, powerSource, isRace, raceMark, baseChangeSeq }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            title = try container.decodeIfPresent(String.self, forKey: .title)
            note = try container.decodeIfPresent(String.self, forKey: .note)
            effort = try container.decodeIfPresent(Int.self, forKey: .effort)
            hasEffort = container.contains(.effort)
            powerSource = try container.decodeIfPresent(RunPowerSource.self, forKey: .powerSource)
            isRace = try container.decodeIfPresent(Bool.self, forKey: .isRace)
            raceMark = try container.decodeIfPresent(RaceMark.self, forKey: .raceMark)
            baseChangeSeq = try container.decodeIfPresent(Int.self, forKey: .baseChangeSeq)
        }
    }

    private struct ShoeBody: Decodable { let id: String?; let brand, model: String; let limitKm: Double? }
    private struct NewRouteBody: Decodable {
        let id: String?
        let name, polyline: String
        let distanceM: Double
        let elevationGainM: Double?
        let shape: RouteShapeChoice
    }

    private struct PreparedAnswer: Encodable {
        struct Run: Encodable { let id, scheduledRunId, name, date, family: String; let steps: [String] = []; let routeId, routeHash: String? }
        struct Route: Encodable { let id, hash, name: String; let distanceM: Double; let polyline: String }

        let version = 2
        let generatedAt: Int
        let today: String
        let cpWatts: Double
        let cpSource: RecordingPowerSource?
        let runs: [Run]
        let routes: [Route]
    }

    private struct NextAnswer: Encodable {
        struct Run: Encodable { let version = 1; let id, name, date: String; let steps: [String] = [] }

        let version = 1
        let runs: [Run]
    }

    /// A list without the unreadable items, which `unreadableIds` names.
    private func list<Item: Encodable & Identifiable>(_ key: String, _ items: [Item], _ account: FakeAccount, incompleteIds: [String] = []) throws -> (Data, Int) where Item.ID == String {
        let unreadable = items.map(\.id).filter(account.unreadable.contains)
        var document: [String: Any] = [key: try JSONSerialization.jsonObject(with: JSONEncoder().encode(items.filter { !unreadable.contains($0.id) }))]
        if !unreadable.isEmpty { document["unreadableIds"] = unreadable }
        if !incompleteIds.isEmpty { document["incompleteIds"] = incompleteIds }
        return (try JSONSerialization.data(withJSONObject: document), 200)
    }

    private func json(_ value: some Encodable) throws -> (Data, Int) { (try JSONEncoder().encode(value), 200) }

    // MARK: Scheduled runs

    private struct BatchAnswer: Encodable { let runs: [ScheduledRun]; let deletedIds: [String] }

    private struct Batch: Decodable {
        struct Link: Decodable { let runId: String }
        struct Write: Decodable {
            let date: String
            let source: WorkoutSource
            let routeId: String?
            let status: ScheduledRunStatus
            let link: Link?
            let baseRevision: Int?
            let locked: Bool?
        }
        struct Operation: Decodable {
            let type: String
            let id: String
            var run: Write?
            var baseRevision: Int?
        }

        let operations: [Operation]
    }

    private enum WriteOutcome { case stored(ScheduledRun), deleted, conflict }

    private static func apply(_ operation: Batch.Operation, to account: inout FakeAccount) -> WriteOutcome {
        let index = account.scheduled.firstIndex { $0.id == operation.id }
        guard let write = operation.run else {
            guard let index, account.scheduled[index].revision == operation.baseRevision else { return .conflict }
            account.scheduled.remove(at: index)
            account.deletedScheduled.insert(operation.id)
            return .deleted
        }
        guard !account.deletedScheduled.contains(operation.id) else { return .conflict }
        var next = ScheduledRun(
            id: operation.id, date: write.date, source: write.source, workout: WorkoutTitle(name: "Workout", family: .easy),
            routeId: write.routeId, status: write.link == nil ? write.status : .done, runId: write.link?.runId
        )
        guard let index else {
            guard write.baseRevision == nil else { return .conflict }
            next.origin = .user
            next.locked = false
            account.scheduled.append(next)
            return .stored(next)
        }
        let present = account.scheduled[index]
        next.workout = present.workout
        next.revision = present.revision
        next.origin = present.origin
        // An edit of a run of the plan locks it. A write of only the status keeps the lock.
        let keepsPlan = write.link == nil && write.date == present.date && write.source == present.source && write.routeId == present.routeId
        next.locked = present.origin == .plan ? write.locked ?? (keepsPlan ? present.isLocked : true) : present.locked
        // A repeat of a stored write changes nothing.
        if next == present { return .stored(present) }
        guard write.baseRevision == present.revision else { return .conflict }
        next.revision += 1
        account.scheduled[index] = next
        return .stored(next)
    }
}

extension FakeRequest {
    init(_ request: URLRequest) {
        let header = request.value(forHTTPHeaderField: "Authorization")
        self.init(
            method: request.httpMethod ?? "GET", path: request.url?.path() ?? "", query: Self.query(request.url), token: header.map { String($0.dropFirst("Bearer ".count)) },
            ifNoneMatch: request.value(forHTTPHeaderField: "If-None-Match"),
            body: request.httpBody ?? request.httpBodyStream.map(Self.read) ?? Data()
        )
    }

    private static func query(_ url: URL?) -> [String: String] {
        let items = url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
        return Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
    }

    /// `URLSession` gives the body to a protocol as a stream.
    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(contentsOf: buffer[..<count]) }
        return data
    }
}

/// Gives each request of a test session to the fake server of its host.
private final class FakeServerProtocol: URLProtocol {
    /// The loader of one request. Only the task of the request uses it after the start.
    private struct Loader: @unchecked Sendable {
        let loader: FakeServerProtocol

        func start(_ response: HTTPURLResponse) { loader.client?.urlProtocol(loader, didReceive: response, cacheStoragePolicy: .notAllowed) }
        func load(_ data: Data) { loader.client?.urlProtocol(loader, didLoad: data) }
        func finish() { loader.client?.urlProtocolDidFinishLoading(loader) }

        func fail(_ error: any Error) { loader.client?.urlProtocol(loader, didFailWithError: error) }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let host = url.host() else { return }
        let received = FakeRequest(request)
        let loader = Loader(loader: self)
        Task {
            do {
                guard let server = await FakeServer.server(host: host) else { throw URLError(.cannotFindHost) }
                let (data, status) = try await server.answer(received)
                let headers = ["Content-Type": "application/json"].merging(await server.headers[received.key] ?? [:]) { $1 }
                guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers) else {
                    throw URLError(.badServerResponse)
                }
                loader.start(response)
                if await server.splits.contains(received.key) {
                    loader.load(data.prefix(data.count / 2))
                    await server.pause(received.key)
                    if await server.breaks.contains(received.key) { throw URLError(.networkConnectionLost) }
                    loader.load(data.suffix(from: data.count / 2))
                } else {
                    loader.load(data)
                }
                loader.finish()
            } catch {
                loader.fail(error)
            }
        }
    }
}
