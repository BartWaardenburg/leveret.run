import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import Observation

/// The state of the phone application: the local copy of the account, the plan edits and the sync state.
///
/// Each screen reads from this store, so the screens open at once and also work offline.
/// The store loads the cache first and then refreshes from the server. An edit goes to the server first,
/// and the store changes the local copy only after the server accepts the edit.
/// Without a server address and a session token, the store shows demo data and keeps edits in memory.
@MainActor
@Observable
final class LeveretPhoneModel {
    /// Where the data comes from.
    enum Mode: Equatable, Sendable {
        /// Generated sample data, without a server.
        case demo
        /// The account on the server, with the local cache.
        case live
    }

    /// The state of the training plan of the server on this iPhone.
    ///
    /// `PUT /plan` replaces the full plan, so the phone sends a plan only after `GET /plan` succeeded.
    /// A plan from the cache alone can be older than the plan on the server.
    enum PlanLoadState: Equatable, Sendable {
        /// `GET /plan` did not answer yet in this session.
        case unloaded
        /// The last `GET /plan` failed.
        case failed
        /// The last `GET /plan` succeeded, so `trainingPlan` is the plan of the server.
        case loaded
    }

    /// The state of the last refresh.
    enum SyncState: Equatable, Sendable {
        case idle
        case syncing
        case synced(Date)
        /// The refresh failed. The date is the save time of the cache, or `nil` without a cache.
        case offline(Date?)
    }

    private(set) var mode: Mode = .demo
    private(set) var sync: SyncState = .idle
    private(set) var runs: [RunRecord] = []
    /// The planned steps of each run, when the phone knows the plan of the run.
    private(set) var runPlans: [String: [PreparedStep]] = [:]
    private(set) var details: [String: RunDetail] = [:]
    private(set) var nextRuns: [PlannedRun] = []
    /// The planned runs of earlier days, for the plan week.
    private(set) var plannedHistory: [PlannedRun] = []
    private(set) var planEdits = PlanEdits()
    private(set) var fitness: FitnessReport?
    private(set) var records: RecordsReport?
    private(set) var shoes: [ShoeRecord] = []
    private(set) var routes: [RouteRecord] = []
    private(set) var stretches: [StretchRecord] = []
    private(set) var settings = SettingsRecord.defaults
    private(set) var watch: WatchLink?
    /// The recovery values of the last 30 mornings. The phone has no Apple Health access yet, so only demo data fills it.
    private(set) var recovery: [RecoveryDay] = []
    private(set) var syncLog: [SyncEvent] = []
    /// The training plan on the server: the goal race, the block weeks and the adaptations. `nil` without a plan.
    private(set) var trainingPlan: TrainingPlan?
    /// The state of `trainingPlan`. Only a loaded plan can change with `PUT /plan`.
    private(set) var planLoadState: PlanLoadState = .unloaded
    /// The active sessions and watch credentials of the account, after `loadAccount()`.
    private(set) var accountSessions: [AccountSession] = []
    /// The deletion state of the account, after `loadAccount()`.
    private(set) var deletion: AccountDeletionStatus?
    /// The fitted critical power that the runner declined with Keep, or `nil`.
    private(set) var keptCpFit: Double?
    /// The relay and the cached runs that the paired watch reported in this session.
    private(set) var watchState = WatchRelayState.empty
    /// The watch recording that moves through this iPhone, or `nil`.
    var relay: RecordingRelayProgress? { watchState.relay }
    /// The prepared runs that the watch reported in its cache.
    var watchHeldRunIds: Set<String> { watchState.heldRunIds }
    /// Runs after a change of a value that the widgets or the Live Activity show.
    @ObservationIgnored var sharedStateDidChange: @MainActor () -> Void = {}
    /// The links to the watch and to Apple Health. `PhoneBridges` sets itself at launch.
    @ObservationIgnored weak var bridges: (any PhoneBridgeActions)?
    /// The session of the phone, or `nil` in the demo.
    private(set) var session: StoredSession?
    /// `true` after the server refused the session. The cache stays, and Today offers the sign-in.
    private(set) var signInRequired = false
    /// The body of `GET /runs/next` for the context of the watch, or `nil`.
    private(set) var preparedRunsDocument: Data?
    /// The time of the fetch of ``preparedRunsDocument``, or `nil`.
    private(set) var preparedRunsFetchedAt: Date?
    /// The WatchConnectivity link and the credential handoff.
    private(set) var watchLink = PhoneWatchLinkState()
    /// Apple Health on this iPhone.
    private(set) var health = PhoneHealthState()
    /// The original samples of the trimmed demo runs, so a restore works without a server.
    private var demoOriginals: [String: RunDetail] = [:]
    /// The demo data before any trim, or `nil` outside the demo.
    @ObservationIgnored private var demoSeed: DemoSeed.Seed?
    /// The goal time of the half marathon in seconds.
    var halfGoalSec: Double = LeveretPhoneModel.defaultHalfGoalSec
    private static let defaultHalfGoalSec: Double = 5400
    /// The last error of an edit, for the banner.
    var errorMessage: String?
    /// The writes and removals on this iPhone that failed: the cache key or `credentials`, and the reason.
    /// A later good write of the same key removes its entry.
    private(set) var storageFailures: [String: String] = [:]

    /// The offline map packs on this iPhone, read from the tile store.
    private(set) var storedPacks: [OfflinePackManifest] = []
    /// The downloads that run, wait or failed in this session, by route.
    private(set) var activePacks: [String: OfflinePackState] = [:]
    /// The bytes of all packs and the shared glyph files on disk.
    private(set) var offlinePackBytes = 0
    /// The free space for important data on this iPhone, or `nil` when the system does not report it.
    private(set) var freeDeviceBytes: Int?
    /// The map manifest of the server, or `nil` before the first answer and in the demo.
    private(set) var mapManifest: MapTileManifest?
    /// The network path, for the map source and the Wi-Fi rule of the downloads.
    let mapNetwork = MapNetwork()
    /// `true` when a pack downloads only on a Wi-Fi network. Stored in `UserDefaults`, on by default.
    var downloadOnWiFiOnly: Bool = UserDefaults.standard.object(forKey: LeveretPhoneModel.wifiOnlyKey) as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(downloadOnWiFiOnly, forKey: Self.wifiOnlyKey)
            enforceWiFiRule()
        }
    }

    private static let wifiOnlyKey = "offline-maps-wifi-only"
    private let tileStore: OfflineTileStore
    private let packDownloader: OfflinePackDownloader
    /// The download task of each route. It waits for Wi-Fi, runs transfers, and ends after a saved or a failed pack.
    @ObservationIgnored private var packTasks: [String: Task<Void, Never>] = [:]
    /// The running transfer of each route. The Wi-Fi rule cancels a transfer, and its download task then waits.
    @ObservationIgnored private var packTransfers: [String: Task<OfflinePackState?, Never>] = [:]
    /// The routes whose transfer the Wi-Fi rule stopped. Their download tasks wait for Wi-Fi and go on.
    @ObservationIgnored private var pausedTransfers: Set<String> = []
    /// The reset of the tile store for the current session. Its value is the generation of the session.
    @ObservationIgnored private var packSession: Task<Int, Never>?
    /// The tile plan of each route at its change sequence.
    @ObservationIgnored private var packPlans: [String: (changeSeq: Int, plan: Result<[TileCoordinate], OfflinePackPlanError>)] = [:]

    private let cache: PhoneCache
    private let now: @Sendable () -> Date
    private let passkeys: any PasskeyAuthorizer
    /// The requests of the signed-in session, or `nil` in the demo.
    private(set) var api: PhoneAPI?
    /// Increments at each sign-in, sign-out and demo load. A request that started in an earlier session
    /// compares its copy after each `await` and drops its response, so the response of an old account
    /// never lands in the state of the next session.
    private var sessionEpoch = 0
    /// The latest passkey sign-in or registration. Its result becomes the session only while it is current.
    private var authAttempts = AuthAttemptGate()

    init(
        cacheDirectory: URL? = nil,
        now: @escaping @Sendable () -> Date = { Date() },
        passkeys: (any PasskeyAuthorizer)? = nil
    ) {
        let base = cacheDirectory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
                .appendingPathComponent("phone-cache", isDirectory: true)
            ?? FileManager.default.temporaryDirectory.appendingPathComponent("phone-cache", isDirectory: true)
        cache = PhoneCache(directory: base)
        let store = OfflineTileStore()
        tileStore = store
        packDownloader = OfflinePackDownloader(store: store)
        self.now = now
        self.passkeys = passkeys ?? Self.systemPasskeys()
        mapNetwork.onChange = { [weak self] in self?.enforceWiFiRule() }
    }

    private static func systemPasskeys() -> any PasskeyAuthorizer {
        #if os(iOS)
        ASPasskeyAuthorizer()
        #else
        FakePasskeyAuthorizer()
        #endif
    }

    /// A store with the demo data, for previews.
    static func demo() -> LeveretPhoneModel {
        let model = LeveretPhoneModel()
        model.loadDemo()
        return model
    }

    // MARK: Lifecycle

    /// Loads the cache or the demo data, then refreshes from the server.
    func start() async {
        if let server = PhoneCredentials.serverURL, let stored = PhoneCredentials.session {
            beginSession(api: PhoneAPI(baseURL: server, token: stored.token), session: stored)
            loadCache()
            await refresh()
            if stored.userId == nil { await identifySession() }
        } else {
            loadDemo()
        }
        await loadOfflinePacks()
    }

    /// Stores the address and the token, clears the cache and loads the account.
    ///
    /// After the first refresh the phone asks `GET /auth/session` for the account, because the watch relay
    /// accepts only recordings of that account.
    func connect(server: String, token: String) async -> Bool {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        let stored = StoredSession(token: trimmed, method: .manual)
        guard PhoneCredentials.save(server: server, session: stored), let url = PhoneCredentials.serverURL else {
            errorMessage = "Address or token not valid"
            return false
        }
        storageFailures = [:]
        clearCache()
        clearState()
        beginSession(api: PhoneAPI(baseURL: url, token: trimmed), session: stored)
        await refresh()
        await identifySession()
        return true
    }

    /// Forgets the address, the token and the cache, and shows the demo data.
    func disconnect() {
        storageFailures = [:]
        if !PhoneCredentials.clear() {
            storageFailures["credentials"] = "The session token is still in the Keychain"
        }
        clearCache()
        loadDemo()
    }

    /// Ends the session on the server without waiting for the answer, then forgets it on this iPhone.
    func signOut() {
        if let token = session?.token, let server = api?.baseURL {
            Task.detached { try? await PasskeyService(baseURL: server).logout(token: token) }
        }
        disconnect()
    }

    // MARK: Passkeys

    /// Signs in with a passkey of the relying party.
    ///
    /// With `immediateOnly`, the system shows no sheet when this iPhone has no passkey. A failure in under
    /// half a second then means that no sheet showed, and the outcome is `noLocalPasskey`.
    func signInWithPasskey(immediateOnly: Bool) async -> PasskeySignInOutcome {
        guard let server = PhoneCredentials.defaultServerURL else { return .unavailable("This build has no server address.") }
        let attempt = authAttempts.begin(sessionEpoch: sessionEpoch)
        defer { authAttempts.end(attempt) }
        let service = PasskeyService(baseURL: server)
        let options: PasskeyLoginOptions
        do {
            options = try PasskeyWire.loginOptions(from: try await service.loginOptions())
        } catch let error as PasskeyWireError {
            return isCurrent(attempt) ? .failed(error.message) : .cancelled
        } catch {
            return isCurrent(attempt) ? .failed(Self.message(error)) : .cancelled
        }
        guard isCurrent(attempt) else { return .cancelled }
        let clock = ContinuousClock()
        let started = clock.now
        let assertion: PasskeyAssertion
        do {
            assertion = try await passkeys.assert(
                challenge: options.challenge, relyingParty: options.relyingParty, immediateOnly: immediateOnly
            )
        } catch {
            guard isCurrent(attempt) else { return .cancelled }
            if case .notAvailable = error { return .unavailable("Passkeys are not available in this build.") }
            if immediateOnly, clock.now - started < .milliseconds(500) { return .noLocalPasskey }
            if case let .failed(text) = error { return .failed(text) }
            return .cancelled
        }
        guard isCurrent(attempt) else { return .cancelled }
        let body = PasskeyWire.loginBody(
            challengeId: options.challengeId, deviceLabel: PhoneDevice.label, credentialId: assertion.credentialId,
            clientDataJSON: assertion.clientDataJSON, authenticatorData: assertion.authenticatorData,
            signature: assertion.signature, userHandle: assertion.userId
        )
        let auth: AuthSession
        do {
            auth = try await service.loginVerify(body: body)
        } catch {
            return isCurrent(attempt) ? .failed(Self.message(error)) : .cancelled
        }
        return await adopt(auth, server: server, method: .passkey, attempt: attempt)
    }

    /// Creates a new account with a new passkey. Each call makes a new account on the server.
    func createAccountWithPasskey() async -> PasskeySignInOutcome {
        guard let server = PhoneCredentials.defaultServerURL else { return .unavailable("This build has no server address.") }
        let attempt = authAttempts.begin(sessionEpoch: sessionEpoch)
        defer { authAttempts.end(attempt) }
        let service = PasskeyService(baseURL: server)
        let options: PasskeyRegistrationOptions
        do {
            options = try PasskeyWire.registrationOptions(from: try await service.registerOptions(deviceLabel: PhoneDevice.label))
        } catch let error as PasskeyWireError {
            return isCurrent(attempt) ? .failed(error.message) : .cancelled
        } catch {
            return isCurrent(attempt) ? .failed(Self.message(error)) : .cancelled
        }
        guard isCurrent(attempt) else { return .cancelled }
        let registration: PasskeyRegistration
        do {
            registration = try await passkeys.register(
                challenge: options.challenge, relyingParty: options.relyingParty, userName: options.userName, userId: options.userId
            )
        } catch {
            guard isCurrent(attempt) else { return .cancelled }
            switch error {
            case .notAvailable: return .unavailable("Passkeys are not available in this build.")
            case .cancelled: return .cancelled
            case let .failed(text): return .failed(text)
            }
        }
        guard isCurrent(attempt) else { return .cancelled }
        let body = PasskeyWire.registrationBody(
            challengeId: options.challengeId, deviceLabel: PhoneDevice.label, credentialId: registration.credentialId,
            clientDataJSON: registration.clientDataJSON, attestationObject: registration.attestationObject
        )
        let auth: AuthSession
        do {
            auth = try await service.registerVerify(body: body)
        } catch {
            return isCurrent(attempt) ? .failed(Self.message(error)) : .cancelled
        }
        return await adopt(auth, server: server, method: .passkey, attempt: attempt)
    }

    /// `true` while the result of `attempt` can still become the session.
    private func isCurrent(_ attempt: AuthAttempt) -> Bool {
        authAttempts.isCurrent(attempt, sessionEpoch: sessionEpoch)
    }

    /// Stores a new session of the server, clears the cache and loads the account.
    ///
    /// A session of an attempt that is no longer current changes nothing on this iPhone. The phone ends that
    /// session on the server without waiting for the answer.
    private func adopt(_ auth: AuthSession, server: URL, method: StoredSession.Method, attempt: AuthAttempt) async -> PasskeySignInOutcome {
        guard isCurrent(attempt) else {
            let token = auth.sessionToken
            Task.detached { try? await PasskeyService(baseURL: server).logout(token: token) }
            return .cancelled
        }
        let stored = StoredSession(
            token: auth.sessionToken, userId: auth.userId, deviceId: auth.deviceId, expiresAtMs: auth.expiresAt, method: method
        )
        guard PhoneCredentials.save(server: server.absoluteString, session: stored) else {
            return .failed("The Keychain refused the session.")
        }
        storageFailures = [:]
        clearCache()
        clearState()
        beginSession(api: PhoneAPI(baseURL: server, token: auth.sessionToken), session: stored)
        await refresh()
        return .signedIn
    }

    /// Asks `GET /auth/session` for the account and the device of a manual session, and stores them.
    private func identifySession() async {
        guard let current = session, let server = api?.baseURL else { return }
        let epoch = sessionEpoch
        let info: SessionInfo
        do {
            info = try await PasskeyService(baseURL: server).session(token: current.token)
        } catch {
            if error == .unauthorized, epoch == sessionEpoch { signInRequired = true }
            return
        }
        guard epoch == sessionEpoch, session?.token == current.token else { return }
        let identified = current.identified(userId: info.userId, deviceId: info.deviceId, expiresAtMs: info.expiresAt)
        if PhoneCredentials.update(identified) {
            storageFailures["credentials"] = nil
        } else {
            storageFailures["credentials"] = "The session is not stored on this iPhone"
        }
        session = identified
        bridges?.sessionChanged()
    }

    private static func message(_ error: any Error) -> String {
        switch error as? PasskeyServiceError {
        case .unauthorized: "The server refused the passkey."
        case let .rejected(text): text
        case .rateLimited: "Too many requests. Wait a minute."
        case let .unavailable(text): text
        case nil: error.localizedDescription
        }
    }

    /// Fetches every document. A document that fails keeps its local copy.
    func refresh() async {
        guard let api else {
            sync = .synced(now())
            sharedStateDidChange()
            return
        }
        let epoch = sessionEpoch
        sync = .syncing
        async let runsResult = Self.attempt { () async throws(PhoneAPIError) in try await api.runs() }
        async let nextResult = Self.attempt { () async throws(PhoneAPIError) in try await api.nextRuns() }
        async let fitnessResult = Self.attempt { () async throws(PhoneAPIError) in try await api.fitness() }
        async let recordsResult = Self.attempt { () async throws(PhoneAPIError) in try await api.records() }
        async let shoesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.shoes() }
        async let routesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.routes() }
        async let stretchesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.stretches() }
        async let settingsResult = Self.attempt { () async throws(PhoneAPIError) in try await api.settings() }
        async let planResult = Self.attempt { () async throws(PhoneAPIError) in try await api.plan() }

        let results = (
            runs: await runsResult, next: await nextResult, fitness: await fitnessResult, records: await recordsResult,
            shoes: await shoesResult, routes: await routesResult, stretches: await stretchesResult, settings: await settingsResult,
            plan: await planResult
        )
        guard epoch == sessionEpoch else { return }
        let routesRefreshed = (try? results.routes.get()) != nil

        var failures: [PhoneAPIError] = []
        apply(results.runs, failures: &failures) { runs = $0.sorted { $0.startedAt > $1.startedAt }; persist(runs, "runs") }
        apply(results.next, failures: &failures) {
            nextRuns = $0.runs
            preparedRunsDocument = $0.document
            preparedRunsFetchedAt = now()
            persist(nextRuns, "next-runs")
            persist(preparedRunsDocument, "next-runs-document")
        }
        apply(results.fitness, failures: &failures) { fitness = $0; persist(fitness, "fitness") }
        apply(results.records, failures: &failures) { records = $0; persist(records, "records") }
        apply(results.shoes, failures: &failures) { shoes = $0; persist(shoes, "shoes") }
        apply(results.routes, failures: &failures) { routes = $0; persist(routes, "routes") }
        apply(results.stretches, failures: &failures) { stretches = $0; persist(stretches, "stretches") }
        apply(results.settings, failures: &failures) { settings = $0; persist(settings, "settings") }
        applyPlan(results.plan, failures: &failures)

        if let failure = failures.first {
            sync = .offline(cache.load([RunRecord].self, key: "runs")?.savedAt)
            log(.failed, failure.message)
            if failures.contains(.unauthorized) { signInRequired = true }
        } else {
            sync = .synced(now())
            signInRequired = false
            log(.refreshed, "\(runs.count) runs, \(nextRuns.count) planned")
        }
        sharedStateDidChange()
        bridges?.accountDocumentsChanged()
        if routesRefreshed { await pruneOrphanPacks(routeIds: Set(routes.map(\.id))) }
        await loadOfflinePacks()
    }

    // MARK: Runs

    /// Returns the samples of a run: from memory, from the cache, or from the server.
    func detail(for runId: String) async -> RunDetail? {
        let epoch = sessionEpoch
        if let detail = details[runId] { return detail }
        let key = Self.detailKey(runId)
        if mode == .live, let cached = cache.load(RunDetail.self, key: key) {
            details[runId] = cached.value
            return cached.value
        }
        if mode == .demo {
            guard let run = run(id: runId) else { return nil }
            let detail = DemoSeed.detail(for: run, steps: runPlans[runId] ?? [], route: routes.first)
            details[runId] = detail
            return detail
        }
        guard let api else { return nil }
        do {
            let detail = try await api.runDetail(id: runId)
            guard epoch == sessionEpoch else { return nil }
            details[runId] = detail
            persist(detail, key)
            return detail
        } catch {
            return nil
        }
    }

    /// Sends the changes of a run. Returns `true` when the server accepted them.
    @discardableResult
    func updateRun(id: String, patch: RunPatch) async -> Bool {
        guard let current = run(id: id) else { return false }
        guard !patch.isEmpty else { return true }
        let epoch = sessionEpoch
        let updated: RunRecord
        if let api {
            do {
                updated = try await api.updateRun(id: id, patch: patch)
            } catch {
                return fail(error, epoch: epoch)
            }
            guard epoch == sessionEpoch else { return false }
        } else {
            updated = patch.applied(to: current)
        }
        replaceRun(updated)
        log(.edited, updated.displayTitle)
        return true
    }

    /// Deletes a run on the server and on the phone.
    @discardableResult
    func deleteRun(id: String) async -> Bool {
        let epoch = sessionEpoch
        if let api {
            do { try await api.deleteRun(id: id) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        }
        let title = run(id: id)?.displayTitle ?? id
        runs.removeAll { $0.id == id }
        details[id] = nil
        removeCached(Self.detailKey(id))
        persist(runs, "runs")
        sharedStateDidChange()
        log(.deleted, title)
        if api != nil { Task { await refresh() } }
        return true
    }

    /// Sends a FIT file to the server. A repeated file gives a duplicate entry in the sync log.
    func importFit(from url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            errorMessage = "File not readable"
            return
        }
        guard let api else {
            log(.imported, "\(url.lastPathComponent) (demo, not stored)")
            return
        }
        let epoch = sessionEpoch
        do {
            let receipt = try await api.importFit(filename: url.lastPathComponent, data: data)
            guard epoch == sessionEpoch else { return }
            log(receipt.deduplicated ? .duplicate : .imported, url.lastPathComponent)
            await refresh()
        } catch {
            fail(error, epoch: epoch)
        }
    }

    /// Trims a run to `range` on its original timeline. Returns `true` when the server accepted the trim.
    @discardableResult
    func trimRun(id: String, range: RunTrimRange) async -> Bool {
        let epoch = sessionEpoch
        let trimmed: RunDetail
        if let api {
            do { trimmed = try await api.trimRun(id: id, range: range) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        } else {
            guard let current = details[id] else { return false }
            var original = demoOriginals[id] ?? current
            original.stepResults = stepResults(for: original)
            original.run = original.run.withEdits(of: current.run)
            demoOriginals[id] = original
            trimmed = DemoSeed.trimmed(original, to: range)
        }
        storeDetail(trimmed)
        log(.edited, "Trimmed \(trimmed.run.displayTitle)")
        return true
    }

    /// Restores the original samples of a trimmed run. Returns `true` when the server accepted the restore.
    @discardableResult
    func restoreRun(id: String) async -> Bool {
        let epoch = sessionEpoch
        let restored: RunDetail
        if let api {
            do { restored = try await api.restoreRun(id: id) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        } else {
            guard var original = demoOriginals.removeValue(forKey: id) else { return false }
            if let current = run(id: id) { original.run = original.run.withEdits(of: current) }
            restored = original
        }
        storeDetail(restored)
        log(.edited, "Restored \(restored.run.displayTitle)")
        return true
    }

    // MARK: Shoes

    @discardableResult
    func addShoe(brand: String, model: String, limitKm: Double?) async -> Bool {
        let epoch = sessionEpoch
        let shoe: ShoeRecord
        if let api {
            do { shoe = try await api.createShoe(brand: brand, model: model, limitKm: limitKm) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        } else {
            shoe = ShoeRecord(
                id: "demo-shoe-\(shoes.count + 1)", brand: brand, model: model, customName: nil, startingKm: 0,
                limitKm: limitKm, loggedKm: 0, defaultFamilies: [], retiredAt: nil, changeSeq: 0
            )
        }
        shoes.append(shoe)
        persist(shoes, "shoes")
        return true
    }

    @discardableResult
    func updateShoe(id: String, patch: ShoePatch) async -> Bool {
        guard shoes.contains(where: { $0.id == id }) else { return false }
        let epoch = sessionEpoch
        if let api {
            let updated: ShoeRecord
            do { updated = try await api.updateShoe(id: id, patch: patch) } catch { return fail(error, epoch: epoch) }
            // Another edit or a refresh can change the list during the request, so the index is looked up again.
            guard epoch == sessionEpoch, let index = shoes.firstIndex(where: { $0.id == id }) else { return false }
            shoes[index] = updated
        } else if let index = shoes.firstIndex(where: { $0.id == id }) {
            if let name = patch.customName { shoes[index].customName = name }
            if let limit = patch.limitKm { shoes[index].limitKm = limit }
            if let retired = patch.retiredAt { shoes[index].retiredAt = retired }
        }
        persist(shoes, "shoes")
        return true
    }

    // MARK: Settings and watch

    @discardableResult
    func saveSettings(_ changed: SettingsRecord) async -> Bool {
        let epoch = sessionEpoch
        if let api {
            let saved: SettingsRecord
            do { saved = try await api.updateSettings(SettingsPatch(changed)) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
            settings = saved
        } else {
            settings = changed
        }
        persist(settings, "settings")
        sharedStateDidChange()
        bridges?.accountDocumentsChanged()
        return true
    }

    /// The proposal to change the critical power in use to the fit of the phone, or `nil`.
    var cpProposal: CpProposal? {
        CpConsent.proposal(fittedWatts: cpFit?.cpWatts, currentWatts: currentCp, keptFittedWatts: keptCpFit)
    }

    /// Sets the fitted critical power as the manual value with `PATCH /settings`.
    @discardableResult
    func acceptCp(_ proposal: CpProposal) async -> Bool {
        var changed = settings
        changed.cpMode = .manual
        changed.manualCpWatts = Double(proposal.fittedWatts)
        guard await saveSettings(changed) else { return false }
        keptCpFit = nil
        persist(keptCpFit, "cp-kept")
        log(.edited, "CP \(proposal.fittedWatts) W")
        return true
    }

    /// Keeps the critical power in use. The phone asks again only after the fit moves again.
    func keepCp(_ proposal: CpProposal) {
        keptCpFit = Double(proposal.fittedWatts)
        persist(keptCpFit, "cp-kept")
    }

    // MARK: Account

    /// Fetches the sessions and the deletion state. The demo builds them from the local data.
    func loadAccount() async {
        let epoch = sessionEpoch
        guard let api else {
            if accountSessions.isEmpty { accountSessions = DemoSeed.sessions(now: now(), watch: watch) }
            if deletion == nil { deletion = AccountDeletionStatus(scheduledFor: nil, counts: localCounts) }
            return
        }
        async let sessionsResult = Self.attempt { () async throws(PhoneAPIError) in try await api.accountSessions() }
        async let deletionResult = Self.attempt { () async throws(PhoneAPIError) in try await api.deletionStatus() }
        let results = (sessions: await sessionsResult, deletion: await deletionResult)
        guard epoch == sessionEpoch else { return }
        switch results.sessions {
        case let .success(sessions): accountSessions = sessions
        case let .failure(error): fail(error, epoch: epoch)
        }
        switch results.deletion {
        case let .success(status): deletion = status
        case let .failure(error): fail(error, epoch: epoch)
        }
    }

    /// Revokes a session or a watch credential. The session of this device cannot be revoked.
    @discardableResult
    func revokeSession(id: String) async -> Bool {
        guard let session = accountSessions.first(where: { $0.id == id }), !session.current else { return false }
        let epoch = sessionEpoch
        if let api {
            do { _ = try await api.revokeSession(id: id) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        }
        accountSessions.removeAll { $0.id == id }
        // The identifier of a session is the device identifier, so a revoked watch credential ends that pairing.
        let revokesPairedWatch = watch.map { $0.deviceId == session.id } ?? false
        let noWatchLeft = session.scope == .watch && accountSessions.allSatisfy { $0.scope != .watch }
        if revokesPairedWatch || noWatchLeft {
            forgetWatch()
            // Without the flag, the unpaired watch asks for a credential and the phone pairs it again at once.
            setAutoPairDeclined(true)
        }
        log(.deleted, "Revoked \(session.label)")
        return true
    }

    /// Writes the export archive to a temporary file and returns its URL, or `nil` after a failure.
    func exportAccount() async -> URL? {
        let epoch = sessionEpoch
        let data: Data
        if let api {
            do { data = try await api.exportAccount() } catch {
                fail(error, epoch: epoch)
                return nil
            }
            guard epoch == sessionEpoch else { return nil }
        } else {
            data = DemoSeed.exportArchive(now: now(), runs: runs.count)
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("leveret-export-\(today).json")
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            errorMessage = "Export not written"
            return nil
        }
        log(.edited, "Exported account data")
        return url
    }

    /// Schedules the deletion of the account in 14 days.
    @discardableResult
    func scheduleDeletion() async -> Bool {
        let epoch = sessionEpoch
        if let api {
            let status: AccountDeletionStatus
            do { status = try await api.scheduleDeletion() } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
            deletion = status
        } else {
            let date = now().addingTimeInterval(Double(AccountDeletionStatus.graceDays) * 86400)
            deletion = AccountDeletionStatus(scheduledFor: AccountDeletionStatus.format(date), counts: localCounts)
        }
        // The server revokes every other session and every watch credential when it schedules the deletion.
        accountSessions.removeAll { !$0.current }
        forgetWatch()
        log(.edited, "Account deletion scheduled")
        return true
    }

    /// Cancels a scheduled deletion.
    @discardableResult
    func cancelDeletion() async -> Bool {
        let epoch = sessionEpoch
        if let api {
            let status: AccountDeletionStatus
            do { status = try await api.cancelDeletion() } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
            deletion = status
        } else {
            deletion = AccountDeletionStatus(scheduledFor: nil, counts: localCounts)
        }
        log(.edited, "Account deletion cancelled")
        return true
    }

    /// Removes the paired watch from this iPhone after the server revoked its credential.
    private func forgetWatch() {
        guard watch != nil else { return }
        watch = nil
        watchState = .empty
        persist(watch, "watch")
        sharedStateDidChange()
    }

    /// The counts of the data on this iPhone, for the demo deletion sheet.
    private var localCounts: AccountDeletionCounts {
        AccountDeletionCounts(
            runs: runs.count, routes: routes.count, stretches: stretches.count, shoes: shoes.count,
            sessions: max(1, accountSessions.count)
        )
    }

    /// Claims the 6-digit code that the watch shows. Returns an error text, or `nil` after a pairing.
    func claimWatch(code: String) async -> String? {
        let digits = code.filter(\.isNumber)
        guard digits.count == 6 else { return "Enter the 6 digits" }
        let epoch = sessionEpoch
        if let api {
            let claimed: WatchLink
            do {
                claimed = try await api.claimWatch(code: digits)
            } catch {
                return error.message
            }
            guard epoch == sessionEpoch else { return "The account changed during the pairing" }
            watch = claimed
        } else {
            let expiry = Int64((now().timeIntervalSince1970 + 90 * 86400) * 1000)
            watch = WatchLink(deviceId: "demo-watch", deviceLabel: "Apple Watch Ultra", expiresAt: expiry)
        }
        persist(watch, "watch")
        sharedStateDidChange()
        log(.edited, "Paired \(watch?.deviceLabel ?? "watch")")
        return nil
    }

    /// Sets the watch recording that moves through this iPhone, or `nil` when no recording moves.
    func setRelay(_ progress: RecordingRelayProgress?) {
        watchState.relay = progress
        sharedStateDidChange()
    }

    /// Sets the prepared runs that the watch reported in its cache.
    func setWatchHeldRunIds(_ ids: Set<String>) {
        guard ids != watchHeldRunIds else { return }
        watchState.heldRunIds = ids
        sharedStateDidChange()
    }

    // MARK: Watch link

    /// `true` when the phone can pair its own watch now: live, with a known account and an active link.
    var canPairWatchFromPhone: Bool {
        WatchPairingPlan.canHandOff(watchPairingFacts)
    }

    /// The facts of the phone for `WatchPairingPlan`.
    var watchPairingFacts: WatchPairingFacts {
        WatchPairingFacts(
            isLive: mode == .live, phoneUserId: session?.userId, isActivated: watchLink.link.isActivated,
            hasCounterpart: watchLink.link.hasCounterpart, status: watchLink.status,
            pairedWatchExpiresAtMs: watch?.expiresAt, autoPairDeclined: watchLink.autoPairDeclined,
            hasPendingHandoff: watchLink.pendingHandoff != nil, nowMs: Int64(now().timeIntervalSince1970 * 1000)
        )
    }

    func setWatchLinkState(_ state: WatchLinkState) {
        guard watchLink.link != state else { return }
        watchLink.link = state
    }

    /// Stores the last status of the watch. The cached runs count only for a watch of this account.
    func setWatchStatus(_ status: WatchLinkStatus) {
        watchLink.status = status
        let ownWatch = status.ownerId != nil && status.ownerId == session?.userId
        setWatchHeldRunIds(ownWatch ? Set(status.heldRunIds) : [])
    }

    /// Marks the start or the end of the pairing requests, with a text for the pairing screen.
    func setWatchPairing(_ isPairing: Bool, message: String?) {
        watchLink.isPairing = isPairing
        watchLink.message = message
    }

    /// Stores the handoff that waits for the watch. The cache holds no token.
    func setPendingHandoff(_ pending: PendingWatchHandoff?) {
        watchLink.pendingHandoff = pending
        persistHandoff()
    }

    func setAutoPairDeclined(_ declined: Bool) {
        guard watchLink.autoPairDeclined != declined else { return }
        watchLink.autoPairDeclined = declined
        persistHandoff()
    }

    /// Stores the pairing that the watch accepted from this iPhone.
    func adoptHandedOffWatch(_ link: WatchLink) {
        watch = link
        persist(watch, "watch")
        sharedStateDidChange()
        log(.edited, "Paired \(link.deviceLabel)")
    }

    /// Opens the sign-in after the server refused the session, for example during a relay upload.
    func requireSignIn() {
        signInRequired = true
    }

    private func persistHandoff() {
        persist(WatchHandoffRecord(pendingHandoff: watchLink.pendingHandoff, autoPairDeclined: watchLink.autoPairDeclined), "watch-handoff")
    }

    // MARK: Apple Health

    func setHealth(_ state: PhoneHealthState) {
        guard health != state else { return }
        health = state
    }

    /// The runs of the account for the duplicate rule.
    var knownRuns: [KnownRun] {
        runs.map { run in
            KnownRun(
                runId: run.id,
                window: RunTimeWindow(sourceId: run.sourceId, startedAtMs: run.startedAt, durationSec: Double(run.durationSec))
            )
        }
    }

    // MARK: Routes

    /// Saves the route in the other direction, or out and back, as a new route.
    @discardableResult
    func saveVariant(of route: RouteRecord, outAndBack: Bool) async -> RouteRecord? {
        let points = outAndBack ? RoutePolyline.outAndBack(route.points) : RoutePolyline.reversed(route.points)
        guard points.count > 1 else { return nil }
        let request = PhoneAPI.NewRoute(
            name: outAndBack ? "\(route.name) out and back" : "\(route.name) reversed",
            distanceM: outAndBack ? route.distanceM * 2 : route.distanceM,
            elevationGainM: outAndBack ? route.elevationGainM * 2 : route.elevationGainM,
            shape: outAndBack ? .outAndBack : route.shape,
            surfaceBreakdown: route.surfaceBreakdown,
            waytypeBreakdown: route.waytypeBreakdown,
            polyline: RoutePolyline.encode(points)
        )
        let epoch = sessionEpoch
        let saved: RouteRecord
        if let api {
            do { saved = try await api.createRoute(request) } catch {
                fail(error, epoch: epoch)
                return nil
            }
            guard epoch == sessionEpoch else { return nil }
        } else {
            saved = RouteRecord(
                id: "demo-route-\(routes.count + 1)", name: request.name, distanceM: request.distanceM,
                elevationGainM: request.elevationGainM, shape: request.shape, surfaceBreakdown: request.surfaceBreakdown,
                waytypeBreakdown: request.waytypeBreakdown, polyline: request.polyline, changeSeq: 0
            )
        }
        routes.append(saved)
        persist(routes, "routes")
        return saved
    }

    @discardableResult
    func deleteRoute(id: String) async -> Bool {
        let epoch = sessionEpoch
        if let api {
            do { try await api.deleteRoute(id: id) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        }
        routes.removeAll { $0.id == id }
        persist(routes, "routes")
        await deletePack(routeId: id)
        return true
    }

    // MARK: Plan

    /// Moves the workout of `from` to `to`, and the workout of `to` to `from`.
    func move(from: String, to: String) {
        let byDate = Dictionary(planEntries.map { ($0.date, $0) }, uniquingKeysWith: { first, _ in first })
        if let source = byDate[from] { setDate(of: source, to: to) }
        if let target = byDate[to] { setDate(of: target, to: from) }
        persist(planEdits, "plan-edits")
        sharedStateDidChange()
    }

    func setSkipped(_ skipped: Bool, date: String) {
        if skipped { planEdits.skipped.insert(date) } else { planEdits.skipped.remove(date) }
        persist(planEdits, "plan-edits")
        sharedStateDidChange()
    }

    /// Puts a workout of the catalogue on `date`. It replaces a phone workout of that day.
    func add(_ workout: CatalogueWorkout, on date: String) {
        planEdits.added.removeAll { $0.date == date }
        planEdits.added.append(PlannedRun(
            id: "local-\(workout.id)-\(date)", name: workout.name, date: date, family: workout.family,
            steps: workout.steps, isOnServer: false
        ))
        planEdits.skipped.remove(date)
        persist(planEdits, "plan-edits")
        sharedStateDidChange()
    }

    /// The route of a planned run on this iPhone, or `nil`.
    func routeId(for run: PlannedRun) -> String? {
        planEdits.routeFor[run.id].flatMap { id in routes.contains { $0.id == id } ? id : nil }
    }

    /// Stores the route of a planned run on this iPhone. `nil` removes the route.
    func setRoute(_ routeId: String?, for run: PlannedRun) {
        planEdits.routeFor[run.id] = routeId
        persist(planEdits, "plan-edits")
    }

    /// `true` when the phone can send the plan with `PUT /plan`: in the demo, or after `GET /plan` succeeded.
    var canSavePlan: Bool { mode == .demo || planLoadState == .loaded }

    /// Fetches the plan with `GET /plan` again, for example after a failed refresh.
    func reloadPlan() async {
        guard let api else {
            planLoadState = .loaded
            return
        }
        let epoch = sessionEpoch
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.plan() }
        guard epoch == sessionEpoch else { return }
        var failures: [PhoneAPIError] = []
        applyPlan(result, failures: &failures)
        if let failure = failures.first { fail(failure, epoch: epoch) }
    }

    /// Applies an adaptation to the block weeks and stores the plan with `PUT /plan`.
    ///
    /// The phone refuses the change until `GET /plan` succeeded, so a failed load never replaces the plan of the server.
    @discardableResult
    func applyAdaptation(_ adaptation: PlanAdaptation) async -> Bool {
        guard canSavePlan else {
            errorMessage = "The plan is not loaded. Load the plan again before you change it."
            return false
        }
        let current = trainingPlan
        let weeks = PlanAdaptationModel.apply(adaptation, to: current?.blockWeeks ?? [])
        let update = TrainingPlanUpdate(
            goalRace: current?.goalRace,
            blockWeeks: weeks,
            adaptations: (current?.adaptations ?? []) + [adaptation]
        )
        let epoch = sessionEpoch
        let saved: TrainingPlan?
        if let api {
            do { saved = try await api.savePlan(update) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        } else {
            saved = TrainingPlan(
                goalRace: update.goalRace, blockWeeks: update.blockWeeks, adaptations: update.adaptations,
                updatedAt: Int64(now().timeIntervalSince1970 * 1000), changeSeq: (current?.changeSeq ?? 0) + 1
            )
        }
        trainingPlan = saved
        persist(trainingPlan, "training-plan")
        log(.edited, "\(adaptation.kind.title) added to the plan")
        return true
    }

    /// The week of the training block that holds `date`, or `nil`.
    func blockWeek(containing date: String) -> PlanBlockWeek? {
        guard let day = IsoDay.epochDay(date) else { return nil }
        return trainingPlan?.blockWeeks.first { week in
            guard let start = IsoDay.epochDay(week.startDate) else { return false }
            return (start...(start + 6)).contains(day)
        }
    }

    // MARK: Offline maps

    /// The state of the pack of each saved route.
    var offlinePacks: [String: OfflinePackState] {
        Dictionary(uniqueKeysWithValues: routes.map { ($0.id, packState(for: $0)) })
    }

    /// The state of the pack of `route`: a running, waiting or failed download, else the pack on this iPhone.
    func packState(for route: RouteRecord) -> OfflinePackState {
        if let active = activePacks[route.id] { return active }
        let stored = storedPacks.first { $0.routeId == route.id }
        // The estimate of a pack that is not on this iPhone: the tiles of the corridor at the average tile size.
        let estimate = (try? packPlan(route).get().count).map { $0 * OfflineMaps.bytesPerTile } ?? 0
        return OfflinePackState.of(
            manifest: stored, routeChangeSeq: route.changeSeq, tilesetId: mapManifest?.tilesetId ?? "", estimatedBytes: estimate
        )
    }

    /// The reason that this iPhone cannot download a pack now, or `nil` when it can.
    var packDownloadBlocker: String? {
        if mode == .demo { return "Sign in to download map packs." }
        guard let mapManifest else { return "The map tiles of the server are not known yet." }
        return mapManifest.available ? nil : "The server has no map tiles yet."
    }

    /// The bytes on this iPhone: the packs on disk and the saved routes.
    var offlineStorage: OfflineStorageBreakdown {
        OfflineStorageBreakdown(regionBytes: offlinePackBytes, routeBytes: savedRouteBytes)
    }

    /// Reads the packs and the free space, and asks the server for the map manifest.
    ///
    /// The demo reads no pack: a pack of an account never shows without its session.
    func loadOfflinePacks() async {
        let epoch = sessionEpoch
        let generation = await packSession?.value
        guard epoch == sessionEpoch else { return }
        // A failed download keeps its tiles for the retry, so only a folder without a task or a state is left over.
        let keep = Set(packTasks.keys).union(activePacks.keys).map { OfflinePackPlan.regionId(routeId: $0) }
        var packs: [OfflinePackManifest] = []
        if mode == .live, generation != nil { packs = await tileStore.packs(keeping: Set(keep)) }
        let bytes = await tileStore.totalBytes()
        guard epoch == sessionEpoch else { return }
        storedPacks = packs
        offlinePackBytes = bytes
        freeDeviceBytes = Self.freeBytes()
        guard let api else { return }
        guard let manifest = try? await api.mapManifest(), epoch == sessionEpoch else { return }
        mapManifest = manifest
    }

    /// Removes the pack and stops the download of each route that is not in `routeIds`.
    ///
    /// The caller gives the routes of a good refresh, so a route that the runner deleted on another device
    /// leaves no pack on this iPhone.
    private func pruneOrphanPacks(routeIds: Set<String>) async {
        let epoch = sessionEpoch
        guard mode == .live, await packSession?.value != nil, epoch == sessionEpoch else { return }
        let running = Set(packTasks.keys).union(activePacks.keys).subtracting(routeIds)
        running.forEach(stopPack)
        let keep = Set(packTasks.keys).union(activePacks.keys).map { OfflinePackPlan.regionId(routeId: $0) }
        let packs = await tileStore.packs(keeping: Set(keep))
        guard epoch == sessionEpoch else { return }
        let orphans = Set(OfflinePackPlan.orphans(packs, routeIds: routeIds).map(\.routeId)).union(running)
        for routeId in orphans {
            _ = await tileStore.delete(regionId: OfflinePackPlan.regionId(routeId: routeId))
        }
    }

    /// Starts the download of the pack of a route. With the Wi-Fi rule on, the download waits for a Wi-Fi network,
    /// and it stops and waits again when the path turns expensive.
    func downloadPack(routeId: String) {
        guard packTasks[routeId] == nil, packDownloadBlocker == nil, let packSession,
              let route = routes.first(where: { $0.id == routeId }), let api, let manifest = mapManifest
        else { return }
        guard case let .success(tiles) = packPlan(route), let bounds = OfflinePackPlan.bounds(for: route.points) else {
            activePacks[routeId] = .failed(reason: "The route is too long for one map pack", completedTiles: 0, totalTiles: 0)
            return
        }
        let tileTemplate = manifest.tileTemplate(apiBase: api.baseURL)
        let glyphTemplate = manifest.labels ? MapTileManifest.glyphTemplate(apiBase: api.baseURL) : nil
        let epoch = sessionEpoch
        activePacks[routeId] = .downloading(completedTiles: 0, totalTiles: tiles.count, bytes: 0)
        packTasks[routeId] = Task { [weak self] in
            let generation = await packSession.value
            while !Task.isCancelled {
                guard let self, epoch == self.sessionEpoch else { return }
                if self.mustWaitForWiFi {
                    self.showWaitingForWiFi(routeId)
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                    continue
                }
                let request = OfflinePackRequest(
                    routeId: route.id, name: route.name, routeChangeSeq: route.changeSeq, tiles: tiles, bounds: bounds,
                    zoomLevels: OfflineMaps.zoomLevels, tileTemplate: tileTemplate, glyphTemplate: glyphTemplate,
                    tilesetId: manifest.tilesetId, wifiOnly: self.downloadOnWiFiOnly, generation: generation
                )
                let last = await self.transfer(request, epoch: epoch)
                guard !Task.isCancelled, epoch == self.sessionEpoch else { return }
                if last == nil, self.pausedTransfers.remove(routeId) != nil { continue }
                if last == .waitingForWiFi {
                    // The system refused a request on an expensive path before the path monitor saw the change.
                    self.showWaitingForWiFi(routeId)
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                    continue
                }
                self.packTasks[routeId] = nil
                if last == nil || last?.manifest != nil { self.activePacks[routeId] = nil }
                await self.loadOfflinePacks()
                return
            }
        }
    }

    /// Runs one transfer of a download, and returns its last state, or `nil` after a stop.
    private func transfer(_ request: OfflinePackRequest, epoch: Int) async -> OfflinePackState? {
        let routeId = request.routeId
        let downloader = packDownloader
        let task = Task { [weak self] () -> OfflinePackState? in
            var last: OfflinePackState?
            for await state in downloader.download(request) {
                guard let self, epoch == self.sessionEpoch else { return nil }
                last = state
                if state != .waitingForWiFi { self.activePacks[routeId] = state }
            }
            return Task.isCancelled ? nil : last
        }
        packTransfers[routeId] = task
        let last = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        if packTransfers[routeId] == task { packTransfers[routeId] = nil }
        return last
    }

    /// `true` when a download must wait: the Wi-Fi rule is on, and the path is expensive or not connected.
    private var mustWaitForWiFi: Bool {
        OfflineTileFetch.waitsForWiFi(
            wifiOnly: downloadOnWiFiOnly, isConnected: mapNetwork.isConnected, isExpensive: mapNetwork.isExpensive
        )
    }

    /// Stops each running transfer when the Wi-Fi rule forbids the path. The downloads keep their tiles and wait.
    private func enforceWiFiRule() {
        guard mustWaitForWiFi else { return }
        for (routeId, transfer) in packTransfers {
            pausedTransfers.insert(routeId)
            transfer.cancel()
            showWaitingForWiFi(routeId)
        }
    }

    private func showWaitingForWiFi(_ routeId: String) {
        if activePacks[routeId] != .waitingForWiFi { activePacks[routeId] = .waitingForWiFi }
    }

    /// Stops the download of a route and forgets its state. The tiles on disk stay.
    private func stopPack(_ routeId: String) {
        packTasks.removeValue(forKey: routeId)?.cancel()
        packTransfers.removeValue(forKey: routeId)?.cancel()
        pausedTransfers.remove(routeId)
        activePacks[routeId] = nil
    }

    /// Stops the download of a route. The store removes the tiles of the unfinished download.
    func cancelPack(routeId: String) {
        stopPack(routeId)
        guard let packSession else { return }
        let store = tileStore
        let regionId = OfflinePackPlan.regionId(routeId: routeId)
        Task { [weak self] in
            await store.discardPartial(regionId, generation: await packSession.value)
            await self?.loadOfflinePacks()
        }
    }

    /// Removes the pack of a route from this iPhone, and returns the freed bytes.
    @discardableResult
    func deletePack(routeId: String) async -> Int {
        stopPack(routeId)
        let freed = await tileStore.delete(regionId: OfflinePackPlan.regionId(routeId: routeId))
        await loadOfflinePacks()
        return freed
    }

    /// The pack on this iPhone that covers `points`, or `nil`.
    func pack(covering points: [GeoPoint]) -> OfflinePackManifest? {
        guard let bounds = GeoBounds.around(points, paddingDegrees: 0) else { return nil }
        return storedPacks.first { $0.bounds.contains(bounds.centre) }
    }

    /// The values that choose the map source of `points`. A change of one of them loads the map again.
    func mapSourceKey(for points: [GeoPoint]) -> MapSourceKey {
        MapSourceKey(
            first: points.first, last: points.last, count: points.count, pack: pack(covering: points)?.regionId,
            online: mode == .live && mapNetwork.isConnected && mapManifest?.available == true
        )
    }

    /// The map style of `points`: a covering pack, else the tiles of the server, else `nil` for the drawn route.
    func mapStyle(for points: [GeoPoint]) async -> ResolvedMapStyle? {
        if let pack = pack(covering: points) {
            return await MapStyleLoader.style(for: .pack(pack), store: tileStore)
        }
        guard mode == .live, mapNetwork.isConnected, let manifest = mapManifest, manifest.available, let base = api?.baseURL else { return nil }
        let source = MapTileSource.online(
            tiles: manifest.tileTemplate(apiBase: base),
            glyphs: manifest.labels ? MapTileManifest.glyphTemplate(apiBase: base) : nil
        )
        return await MapStyleLoader.style(for: source, store: tileStore)
    }

    /// The tile plan of a route, computed once per change of the route.
    private func packPlan(_ route: RouteRecord) -> Result<[TileCoordinate], OfflinePackPlanError> {
        if let cached = packPlans[route.id], cached.changeSeq == route.changeSeq { return cached.plan }
        let plan = OfflinePackPlan.tiles(for: route.points)
        packPlans[route.id] = (route.changeSeq, plan)
        return plan
    }

    /// Stops each download of the session and forgets the session state of the packs.
    private func resetOfflinePacks() {
        packTasks.values.forEach { $0.cancel() }
        packTransfers.values.forEach { $0.cancel() }
        packTasks = [:]
        packTransfers = [:]
        pausedTransfers = []
        activePacks = [:]
        packPlans = [:]
        mapManifest = nil
    }

    /// Forgets the packs of the earlier account. A pack holds the route name and its area.
    ///
    /// The next ``beginSession(api:session:)`` resets the tile store, and the store removes the packs from disk.
    private func clearOfflinePacks() {
        resetOfflinePacks()
        storedPacks = []
        offlinePackBytes = 0
    }

    /// Resets the tile store for the session of `owner`, after the reset of the session before it.
    ///
    /// Without an owner the store removes every pack. A download of an earlier session writes no byte,
    /// because the store refuses each write of an earlier generation.
    private func startPackSession(owner: String?) {
        let previous = packSession
        let store = tileStore
        packSession = Task {
            _ = await previous?.value
            return await store.resetForSession(ownerId: owner)
        }
    }

    /// The free space for important data on the volume of the app.
    private static func freeBytes() -> Int? {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        guard let capacity = try? home.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            .volumeAvailableCapacityForImportantUsage
        else { return nil }
        return Int(capacity)
    }

    /// The bytes of the saved routes on this iPhone: the size of the route cache file.
    ///
    /// The demo keeps its routes in memory only, so it gives the size of the encoded routes.
    var savedRouteBytes: Int {
        if mode == .live { return cache.storedByteCount(key: "routes") ?? 0 }
        return (try? JSONEncoder().encode(routes).count) ?? 0
    }

    // MARK: Recovery

    /// The 30-day context of the sleep, the resting heart rate and the HRV.
    var recoveryContexts: (sleep: RecoveryContext, restingHeartRate: RecoveryContext, hrv: RecoveryContext) {
        (
            sleep: RecoveryBaseline.context(recovery.map { RecoverySample(date: $0.date, value: $0.sleepHours) }, endingOn: today),
            restingHeartRate: RecoveryBaseline.context(recovery.map { RecoverySample(date: $0.date, value: $0.restingHeartRate) }, endingOn: today),
            hrv: RecoveryBaseline.context(recovery.map { RecoverySample(date: $0.date, value: $0.hrvMs) }, endingOn: today)
        )
    }

    // MARK: Derived values

    /// A text for the warning banner when this iPhone failed to store or remove data, or `nil`.
    var storageWarning: String? {
        guard !storageFailures.isEmpty else { return nil }
        if let credentials = storageFailures["credentials"] { return credentials }
        return "Changes are not stored on this iPhone. They are lost when the app closes."
    }

    /// The step results of a run: from the server, or from the plan of the run on this iPhone.
    func stepResults(for detail: RunDetail) -> [RunStepResult] {
        if let trim = detail.trim {
            return RunStepResult.trimmed(detail.stepResults, to: trim, samples: detail.columns.samples)
        }
        if !detail.stepResults.isEmpty { return detail.stepResults }
        guard let steps = runPlans[detail.run.id], !steps.isEmpty else { return [] }
        return RunStepResult.derive(steps: steps, elapsedSec: detail.columns.elapsedSec, powerW: detail.columns.powerW)
    }

    var today: String { IsoDay.string(from: now()) }

    var isSyncing: Bool { sync == .syncing }

    func run(id: String) -> RunRecord? { runs.first { $0.id == id } }

    func shoe(id: String?) -> ShoeRecord? { id.flatMap { id in shoes.first { $0.id == id } } }

    var activeShoes: [ShoeRecord] { shoes.filter { !$0.isRetired } }

    /// Every planned run with the plan edits: moved runs on their new day, phone workouts, one run for each day.
    var planEntries: [PlannedRun] {
        var byDate: [String: PlannedRun] = [:]
        for run in plannedHistory + nextRuns {
            var copy = run
            if let moved = planEdits.movedTo[run.id] { copy.date = moved }
            if byDate[copy.date] == nil { byDate[copy.date] = copy }
        }
        for run in planEdits.added {
            var copy = run
            if let moved = planEdits.movedTo[run.id] { copy.date = moved }
            byDate[copy.date] = copy
        }
        return byDate.values.sorted { $0.date < $1.date }
    }

    /// The next planned run from today that is not done and not skipped.
    var nextRun: PlannedRun? {
        let doneDays = Set(runs.map(\.day))
        return planEntries.first { entry in
            entry.date >= today && !planEdits.skipped.contains(entry.date) && !(entry.date == today && doneDays.contains(today))
        }
    }

    /// The days from Monday to Sunday of the current week.
    var planWeek: [PlanDay] {
        let entries = Dictionary(planEntries.map { ($0.date, $0) }, uniquingKeysWith: { first, _ in first })
        let loads = Dictionary((fitness?.series ?? []).map { ($0.date, $0.load) }, uniquingKeysWith: { first, _ in first })
        return PlanWeek.dates(weekContaining: today).map { date in
            let entry = entries[date]
            let dayRuns = runs.filter { $0.day == date }
            return PlanDay(
                date: date,
                title: entry?.name,
                family: entry?.family,
                steps: entry?.steps ?? [],
                preparedRunId: entry?.isOnServer == true ? entry?.id : nil,
                plannedKm: entry.map(Self.estimatedKm) ?? 0,
                plannedLoad: entry.map(Self.estimatedLoad) ?? 0,
                doneKm: dayRuns.reduce(0) { $0 + $1.distanceM / 1000 },
                doneLoad: loads[date] ?? 0,
                skipped: planEdits.skipped.contains(date)
            )
        }
    }

    /// The weekly load budget: the budget of the current block week, or else seven days at the current fitness.
    var loadBudget: Double {
        if let week = blockWeek(containing: today) { return week.loadBudget }
        guard let fitnessLevel = fitness?.series.last?.fitness, fitnessLevel > 0 else { return 300 }
        return (fitnessLevel * 7 / 10).rounded() * 10
    }

    var weekSummary: PlanWeekSummary { PlanWeek.summary(planWeek, loadBudget: loadBudget) }

    /// The kilometers and the load of the last 7 days, oldest first.
    var lastSevenDays: [DayVolume] {
        let loads = Dictionary((fitness?.series ?? []).map { ($0.date, $0.load) }, uniquingKeysWith: { first, _ in first })
        var entries = runs.map { DayVolume(date: $0.day, km: $0.distanceM / 1000, load: 0) }
        entries += loads.map { DayVolume(date: $0.key, km: 0, load: $0.value) }
        return PlanWeek.dailyVolume(entries, endingOn: today)
    }

    /// The best power for each duration over the runs of the last 90 days.
    var powerEnvelope: [PowerCurvePoint] {
        let cutoff = IsoDay.adding(-90, to: today) ?? today
        return CriticalPowerFit.envelope(runs.filter { $0.day >= cutoff }.map(\.bestPowers))
    }

    var cpFit: CriticalPowerFit? { CriticalPowerFit.fit(powerEnvelope) }

    /// The critical power in use for Today, Plan and Fitness: the manual value, or else the value of the server.
    ///
    /// The fit of the phone is not in use until the runner accepts the proposal.
    var currentCp: Double? {
        CpConsent.effectiveWatts(
            isManual: settings.cpMode == .manual, manualWatts: settings.manualCpWatts, serverWatts: fitness?.latestCpWatts
        )
    }

    /// The unit of every distance and pace on the phone screens.
    var units: DistanceUnitChoice { settings.distanceUnit }

    /// The best efforts of each standard distance, all time.
    func efforts(distanceM: Int, currentYear: Bool = false) -> [EffortRecord] {
        guard let set = records?.distances.first(where: { $0.distanceM == distanceM }) else { return [] }
        return currentYear ? set.currentYear : set.allTime
    }

    var halfRange: RaceTimeRange? {
        let efforts = (records?.distances ?? []).compactMap { set in
            set.allTime.min { $0.elapsedSeconds < $1.elapsedSeconds }
        }
        return RaceTimeRange.predict(from: efforts)
    }

    /// The share of the work time with power in the target, from 0 to 1, or `nil` without a power plan.
    func inTargetShare(_ detail: RunDetail) -> Double? {
        RunStepResult.inTargetShare(stepResults(for: detail))
    }

    /// The planned kilometers of a run, at an easy pace for its family.
    static func estimatedKm(_ run: PlannedRun) -> Double {
        WorkoutStripLayout.plannedMeters(run.steps, paceSecPerKm: estimatedPace(run.family)) / 1000
    }

    /// The planned load of a run: hours times the square of the intensity of its family, times 100.
    static func estimatedLoad(_ run: PlannedRun) -> Double {
        let intensity: Double
        switch run.family {
        case .easy, .none: intensity = 0.75
        case .long: intensity = 0.8
        case .reps: intensity = 0.9
        case .steadyHard: intensity = 0.88
        case .test: intensity = 0.95
        }
        return (run.plannedSeconds / 3600 * intensity * intensity * 100).rounded()
    }

    private static func estimatedPace(_ family: RecordingFamily?) -> Double {
        switch family {
        case .easy, .none: 330
        case .long: 320
        case .reps: 300
        case .steadyHard: 285
        case .test: 300
        }
    }

    // MARK: Private

    private func setDate(of run: PlannedRun, to date: String) {
        if let index = planEdits.added.firstIndex(where: { $0.id == run.id }) {
            planEdits.added[index].date = date
        } else {
            planEdits.movedTo[run.id] = date
        }
    }

    /// Stores a run detail from a trim or a restore, with its new summary in the run list.
    ///
    /// The load, the best efforts and the shoe distance follow from the runs. The server computes them for an
    /// account, so the phone fetches them again. The demo computes its own.
    private func storeDetail(_ detail: RunDetail) {
        let previous = run(id: detail.run.id)
        details[detail.run.id] = detail
        persist(detail, Self.detailKey(detail.run.id))
        replaceRun(detail.run)
        if api != nil {
            Task { await refresh() }
        } else if let demoSeed {
            let trims = demoOriginals.compactMap { id, original in details[id].map { (original: original, trimmed: $0) } }
            (fitness, records) = DemoSeed.totals(of: demoSeed, trims: trims)
            if let previous, let index = shoes.firstIndex(where: { $0.id == detail.run.shoeId }) {
                shoes[index].loggedKm += (detail.run.distanceM - previous.distanceM) / 1000
            }
            sharedStateDidChange()
        }
    }

    private func replaceRun(_ updated: RunRecord) {
        guard let index = runs.firstIndex(where: { $0.id == updated.id }) else { return }
        runs[index] = updated
        if var detail = details[updated.id] {
            detail.run = updated
            details[updated.id] = detail
        }
        persist(runs, "runs")
        sharedStateDidChange()
    }

    /// Shows the error of a request. A request of an earlier session shows nothing.
    @discardableResult
    private func fail(_ error: PhoneAPIError, epoch: Int) -> Bool {
        guard epoch == sessionEpoch else { return false }
        errorMessage = error.message
        log(.failed, error.message)
        return false
    }

    /// Starts a session. The watch state of the earlier session never carries over.
    private func beginSession(api: PhoneAPI?, session: StoredSession?) {
        sessionEpoch += 1
        resetOfflinePacks()
        watchState = .empty
        self.api = api
        self.session = session
        signInRequired = false
        watchLink.status = nil
        watchLink.message = nil
        mode = api == nil ? .demo : .live
        startPackSession(owner: api == nil ? nil : session.map { OfflineTileStore.owner(token: $0.token) })
        bridges?.sessionChanged()
    }

    private func log(_ kind: SyncEvent.Kind, _ text: String) {
        let event = SyncEvent(id: UUID().uuidString, at: now(), kind: kind, text: text)
        syncLog.insert(event, at: 0)
        if syncLog.count > 50 { syncLog.removeLast(syncLog.count - 50) }
        persist(syncLog, "sync-log")
    }

    /// Stores the result of `GET /plan` and its load state.
    private func applyPlan(_ result: Result<TrainingPlan?, PhoneAPIError>, failures: inout [PhoneAPIError]) {
        switch result {
        case let .success(plan):
            trainingPlan = plan
            planLoadState = .loaded
            persist(trainingPlan, "training-plan")
        case let .failure(error):
            planLoadState = .failed
            failures.append(error)
        }
    }

    private func apply<Value>(
        _ result: Result<Value, PhoneAPIError>,
        failures: inout [PhoneAPIError],
        _ update: (Value) -> Void
    ) {
        switch result {
        case let .success(value): update(value)
        case let .failure(error): failures.append(error)
        }
    }

    private nonisolated static func attempt<Value: Sendable>(
        _ operation: @Sendable () async throws(PhoneAPIError) -> Value
    ) async -> Result<Value, PhoneAPIError> {
        do { return .success(try await operation()) } catch { return .failure(error) }
    }

    /// Writes a value to the cache. The demo data stays in memory only. A failed write shows the storage warning.
    private func persist<Value: Encodable>(_ value: Value, _ key: String) {
        guard mode == .live else { return }
        do {
            try cache.save(value, key: key, now: now())
            storageFailures[key] = nil
        } catch {
            storageFailures[key] = Self.reason(error)
        }
    }

    private func removeCached(_ key: String) {
        guard mode == .live else { return }
        do {
            try cache.remove(key: key)
            storageFailures[key] = nil
        } catch {
            storageFailures[key] = Self.reason(error)
        }
    }

    private func clearCache() {
        clearOfflinePacks()
        do {
            try cache.clear()
        } catch {
            storageFailures["cache"] = Self.reason(error)
        }
    }

    private static func reason(_ error: PhoneCacheError) -> String {
        switch error {
        case let .invalidKey(key): "Invalid cache key \(key)"
        case .encodingFailed: "Value not encodable"
        case let .writeFailed(text): text
        case let .removeFailed(text): text
        }
    }

    private func loadCache() {
        runs = cache.load([RunRecord].self, key: "runs")?.value ?? []
        nextRuns = cache.load([PlannedRun].self, key: "next-runs")?.value ?? []
        planEdits = cache.load(PlanEdits.self, key: "plan-edits")?.value ?? PlanEdits()
        fitness = cache.load(FitnessReport.self, key: "fitness")?.value
        records = cache.load(RecordsReport.self, key: "records")?.value
        shoes = cache.load([ShoeRecord].self, key: "shoes")?.value ?? []
        routes = cache.load([RouteRecord].self, key: "routes")?.value ?? []
        stretches = cache.load([StretchRecord].self, key: "stretches")?.value ?? []
        settings = cache.load(SettingsRecord.self, key: "settings")?.value ?? .defaults
        watch = cache.load(WatchLink.self, key: "watch")?.value
        let document = cache.load(Data.self, key: "next-runs-document")
        preparedRunsDocument = document?.value
        preparedRunsFetchedAt = document?.savedAt
        let handoff = cache.load(WatchHandoffRecord.self, key: "watch-handoff")?.value
        watchLink.pendingHandoff = handoff?.pendingHandoff
        watchLink.autoPairDeclined = handoff?.autoPairDeclined ?? false
        syncLog = cache.load([SyncEvent].self, key: "sync-log")?.value ?? []
        trainingPlan = cache.load(TrainingPlan.self, key: "training-plan")?.value
        keptCpFit = cache.load(Double.self, key: "cp-kept")?.value
        planLoadState = .unloaded
        if let saved = cache.load([RunRecord].self, key: "runs")?.savedAt { sync = .offline(saved) }
        sharedStateDidChange()
    }

    private func loadDemo() {
        beginSession(api: nil, session: nil)
        preparedRunsDocument = nil
        preparedRunsFetchedAt = nil
        watchLink.pendingHandoff = nil
        watchLink.autoPairDeclined = false
        let seed = DemoSeed.make(today: today)
        demoSeed = seed
        runs = seed.runs
        runPlans = seed.runPlans
        details = [:]
        nextRuns = seed.nextRuns
        plannedHistory = seed.plannedHistory
        planEdits = PlanEdits()
        fitness = seed.fitness
        records = seed.records
        shoes = seed.shoes
        routes = seed.routes
        stretches = seed.stretches
        settings = .defaults
        watch = seed.watch
        recovery = seed.recovery
        syncLog = []
        trainingPlan = seed.plan
        planLoadState = .loaded
        accountSessions = []
        deletion = nil
        keptCpFit = nil
        demoOriginals = [:]
        halfGoalSec = 6480
        errorMessage = nil
        sync = .synced(now())
        sharedStateDidChange()
    }

    private func clearState() {
        runs = []
        runPlans = [:]
        details = [:]
        nextRuns = []
        plannedHistory = []
        planEdits = PlanEdits()
        fitness = nil
        records = nil
        shoes = []
        routes = []
        stretches = []
        settings = .defaults
        watch = nil
        recovery = []
        syncLog = []
        trainingPlan = nil
        planLoadState = .unloaded
        accountSessions = []
        deletion = nil
        keptCpFit = nil
        demoOriginals = [:]
        demoSeed = nil
        halfGoalSec = Self.defaultHalfGoalSec
        errorMessage = nil
        preparedRunsDocument = nil
        preparedRunsFetchedAt = nil
        watchLink.pendingHandoff = nil
        watchLink.autoPairDeclined = false
    }

    /// The cache key of the samples of a run. A hash keeps any run identifier a safe file name.
    private static func detailKey(_ runId: String) -> String {
        "run-" + String(SHA256.hex(Data(runId.utf8)).prefix(40))
    }
}
