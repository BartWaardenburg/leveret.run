import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import Observation

/// The state of the phone application: the local copy of the account, its plan and the sync state.
///
/// Each screen reads from this store, so the screens open at once and also work offline.
/// The store loads the cache first and then refreshes from the server. An edit goes to the server first,
/// and the store changes the local copy only after the server accepts the edit.
/// Without a session, the store is empty and the app shows the sign-in screen. The demo is a choice there, and it keeps
/// its edits in memory.
@MainActor
@Observable
final class LeveretPhoneModel {
    /// Where the data comes from.
    enum Mode: Equatable, Sendable {
        /// The store did not look for a session yet.
        case starting
        /// No session and no data. The app shows the sign-in screen.
        case signedOut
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

    /// The state of the scheduled runs of the server in this session.
    enum ScheduleState: Equatable, Sendable {
        /// `GET /scheduled-runs` did not answer yet. ``schedule`` can hold the cached weeks.
        case unread
        /// The last read or write succeeded.
        case current
        case failed
    }

    /// The state of the workouts that the server suggests for today.
    enum SuggestionState: Equatable, Sendable {
        case idle
        case loading
        case failed
        case loaded(TodaySuggestions)
    }

    /// The day, the plan and the settings that the suggestions of the server follow from. An answer to another request is old.
    struct SuggestionRequest: Equatable, Sendable {
        fileprivate let session: Int
        fileprivate let facts: PredictionFacts
        fileprivate let plan: TrainingPlan?
        fileprivate let schedule: [ScheduledRun]
        let date: String
    }

    /// The outcome of a write of the training plan.
    enum PlanSave: Equatable, Sendable {
        case saved
        /// Another device changed the plan first. The value is the plan of the server, or `nil` without a plan.
        case changedElsewhere(TrainingPlan?)
        case notSaved(String)
    }

    /// The outcome of an edit of a run.
    enum RunSave: Equatable, Sendable {
        case saved
        /// Another device changed an edited field. The value is the run of the server.
        case changedElsewhere(RunRecord)
        case notSaved
    }

    /// The outcome of a new name.
    enum NameSave: Equatable, Sendable {
        case saved
        /// Another device changed the name. The value is the item of the server.
        case changedElsewhere(NamedItem)
        case notSaved
    }

    /// The outcome of a save of the settings.
    enum SettingsSave: Equatable, Sendable {
        case saved
        /// Another device changed the same value. ``settings`` holds the settings of the server.
        case changedElsewhere
        case notSaved
    }

    /// The generation of a plan: the edits that go first, the dry run, the write, and the read after it.
    struct PlanBuild: Equatable, Sendable {
        enum Phase: Equatable, Sendable {
            /// The phone sends the waiting edits and asks for a dry run.
            case loading
            /// The dry run answered. The store of the server is as it was.
            case ready(GeneratedPlan)
            /// The server stores the plan, and then the phone reads the new runs. No other edit of the plan starts.
            case applying(GeneratedPlan)
            case applied
            case refused(PlanRefusal)
            /// The server does not have each edit of this phone, so the phone asks for no dry run.
            case editsNotSent
            /// Another device changed the plan or an edited run first. The phone has the values of the server.
            case changedElsewhere
            /// The dry run failed.
            case failed
            /// The write has no answer, so the server can have the new plan.
            case notConfirmed
        }

        fileprivate let number: Int
        fileprivate(set) var phase: Phase
    }

    /// A line at the top of the plan screens after a write that did not go as asked.
    enum PlanBanner: Equatable, Sendable {
        /// Another device changed the run first. The week shows its values.
        case conflict
        /// The server did not take one or more writes. A retry sends them again.
        case notSaved
    }

    private(set) var mode: Mode = .starting
    private(set) var sync: SyncState = .idle {
        didSet { if sync != .syncing { settledSync = sync } }
    }
    /// The state of the last refresh that ended. A stopped refresh goes back to it.
    @ObservationIgnored private var settledSync: SyncState = .idle
    /// The start of the last refresh in this session, or `nil` before the first one.
    @ObservationIgnored private var refreshedAt: Date?
    private(set) var runs: [RunRecord] = [] {
        didSet {
            runsDigest = RunRecord.predictionDigest(runs)
            predictionFactsDidChange()
        }
    }
    /// The runs as one text, for ``predictionFacts``.
    private var runsDigest = RunRecord.predictionDigest([])
    /// The planned steps of each run, when the phone knows the plan of the run.
    private(set) var runPlans: [String: [PreparedStep]] = [:]
    private(set) var details: [String: RunDetail] = [:]
    /// The scheduled runs around the shown week and the current week, or `nil` before the first read without a cache.
    private(set) var schedule: ScheduledWindow?
    private(set) var scheduleState: ScheduleState = .unread
    /// The writes of scheduled runs that wait for the server or failed.
    private var planWrites = PlanWriteQueue()
    /// The callers that wait until no write is on its way to the server.
    @ObservationIgnored private var writeWaiters: [CheckedContinuation<Void, Never>] = []
    /// The generation that the build sheet shows, or `nil` without the sheet.
    private(set) var planBuild: PlanBuild?
    @ObservationIgnored private var planBuildCount = 0
    /// The number of edits that the server refused in this session because another device changed the run first.
    @ObservationIgnored private var editConflicts = 0
    /// `true` while the plan, its runs or the documents of the watch can be older than a write that the server has.
    @ObservationIgnored private var planNeedsRead = false
    /// The last read of the workouts for today, with its request. Screens use ``suggestions``.
    private var heldSuggestions: (request: SuggestionRequest, state: SuggestionState)?
    @ObservationIgnored private var suggestionReads = 0
    /// The task that ends the conflict banner, or `nil` while no conflict shows.
    private var conflictTimer: Task<Void, Never>?
    /// The scheduled runs that a read of this session no longer had.
    private(set) var lostRunIds: Set<String> = []
    /// The last plan sheet whose write the server stored. The sheet closes itself.
    private(set) var finishedPlanSheet: UUID?
    /// A day of the week that the Plan tab shows, or `nil` for the current week.
    private(set) var shownPlanDay: String?
    /// The saved workouts and the templates, or `nil` before the first read without a cache.
    private(set) var workoutLibrary: WorkoutLibrary?
    /// `true` when the last read of the workouts failed.
    private(set) var workoutLibraryFailed = false
    /// The time zone that the server refused in this session, so the phone does not send it with each refresh.
    @ObservationIgnored private var refusedTimeZone: String?
    /// The last fitness report. Screens use ``fitness``.
    private var fitnessReport: FitnessReport?
    /// The last records report. Screens use ``records``.
    private var recordsReport: RecordsReport?
    /// The last prediction of the server with its facts. Screens and widgets use ``prediction``.
    private var storedPrediction: StoredPrediction?
    /// The facts of the last request for the prediction, or `nil` before the first one of the session.
    @ObservationIgnored private var askedPrediction: PredictionFacts?
    @ObservationIgnored private var newItemIds = NewItemIds()
    /// The last edit of each run whose answer did not arrive.
    @ObservationIgnored private var lostRunEdits: [String: LostRunEdit] = [:]
    /// The settings that the phone sent without an answer after the last good read. The server can have them.
    @ObservationIgnored private var lostSettings: [SettingsRecord] = []
    /// The last plan that the phone sent without an answer. The server can have it.
    @ObservationIgnored private var lostPlan: TrainingPlanUpdate?
    /// The items of the last good answer for each list that the server could not read. They are not deleted.
    private var unreadableIds: [AccountVersions.Document: Set<String>] = [:]
    /// The number of reads of the prediction that have no answer yet, without the reads of a refresh.
    private var predictionReads = 0
    /// The order of the writes and the refreshes. It decides whether a response, a detail or a total is current.
    private var versions = AccountVersions()
    private(set) var shoes: [ShoeRecord] = []
    private(set) var routes: [RouteRecord] = []
    /// All stretches, also the archived ones. A list shows ``activeStretches``.
    private(set) var stretches: [StretchRecord] = []
    private(set) var settings = SettingsRecord.defaults {
        didSet { predictionFactsDidChange() }
    }
    private(set) var watch: WatchLink?
    /// The recovery values of the last 30 mornings. The phone has no Apple Health access yet, so only demo data fills it.
    private(set) var recovery: [RecoveryDay] = []
    private(set) var syncLog: [SyncEvent] = []
    /// The training plan on the server: the goal race, the block weeks and the adaptations. `nil` without a plan.
    private(set) var trainingPlan: TrainingPlan? {
        didSet { predictionFactsDidChange() }
    }
    /// The state of `trainingPlan`. Only a loaded plan can change with `PUT /plan`.
    private(set) var planLoadState: PlanLoadState = .unloaded
    /// The active sessions and watch credentials of the account, after `loadAccount()`.
    private(set) var accountSessions: [AccountSession] = []
    /// The archives with the recordings of the account, or `nil` in the demo and before the first answer.
    private(set) var exportArchives: ExportArchives?
    private var downloads: [DownloadItem: DownloadState] = [:]
    @ObservationIgnored private var downloadTasks: [DownloadItem: Task<Void, Never>] = [:]
    /// `true` while the export of the account data runs, also during its passkey check.
    private(set) var isExporting = false
    /// `true` while the schedule of a deletion runs, also during its passkey check.
    private(set) var isSchedulingDeletion = false
    /// The deletion state of the account, after `loadAccount()`.
    private(set) var deletion: AccountDeletionStatus?
    /// The fitted critical power that the runner declined with Keep, or `nil`.
    private(set) var keptCpFit: Double?
    /// The relay and the cached runs that the paired watch reported in this session.
    private(set) var watchState = WatchRelayState.empty
    /// The watch recording that moves through this iPhone, or `nil`.
    var relay: RecordingRelayProgress? { watchState.relay }
    /// Runs at a sign-out and before the data of another account loads. The widgets then drop their values at once.
    @ObservationIgnored var accountWillChange: @MainActor () -> Void = {}
    /// Runs after a change of a value that the widgets or the Live Activity show.
    @ObservationIgnored var sharedStateDidChange: @MainActor () -> Void = {}
    /// The links to the watch and to Apple Health. `PhoneBridges` sets itself at launch.
    @ObservationIgnored weak var bridges: (any PhoneBridgeActions)?
    /// The session of the phone, or `nil` in the demo.
    private(set) var session: StoredSession?
    /// `true` after the server refused the session. The cache stays, and Today offers the sign-in.
    private(set) var signInRequired = false
    /// The prepared runs for the context and the route files of the watch.
    private(set) var watchPlan = WatchPlanDocuments()
    /// The WatchConnectivity link and the credential handoff.
    private(set) var watchLink = PhoneWatchLinkState()
    /// The last session with a known account before a manual token, until the server names the account of the token.
    @ObservationIgnored private var leftSession: (scope: String, api: PhoneAPI)?
    /// Apple Health on this iPhone.
    private(set) var health = PhoneHealthState()
    /// The original samples of the trimmed demo runs, so a restore works without a server.
    private var demoOriginals: [String: RunDetail] = [:]
    /// The demo data before any trim, or `nil` outside the demo.
    @ObservationIgnored private var demoSeed: DemoSeed.Seed?
    /// The last error of an edit. The open form shows it, or else an alert.
    var errorMessage: String?
    /// The open forms that show their own errors, the front one last.
    private(set) var openForms: [UUID] = []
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
    let mapNetwork: MapNetwork
    /// `true` when a pack downloads only on a Wi-Fi network. On by default.
    ///
    /// `UserDefaults` holds one value for each account. The demo keeps its value in memory only.
    var downloadOnWiFiOnly: Bool {
        get { wifiOnlyChoice ?? true }
        set {
            wifiOnlyChoice = newValue
            if let session { defaults.set(newValue, forKey: Self.wifiOnlyKey(session)) }
            enforceWiFiRule()
        }
    }

    /// The choice of this account for ``downloadOnWiFiOnly``, or `nil` before a choice.
    private var wifiOnlyChoice: Bool?

    /// The start of each Wi-Fi key. The bare text is a key without an owner, so no session reads it.
    private static let wifiOnlyPrefix = "offline-maps-wifi-only"

    private static func wifiOnlyKey(_ session: StoredSession) -> String { "\(wifiOnlyPrefix)-\(session.ownerScope)" }

    private func storedWifiOnly(_ session: StoredSession) -> Bool? {
        defaults.object(forKey: Self.wifiOnlyKey(session)) as? Bool
    }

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

    /// The files that the screens export for the share sheet.
    @ObservationIgnored let exports: ExportFiles
    /// The caches of the accounts on this iPhone.
    private let caches: AccountCaches
    /// The cache of the account of the session. The demo writes nothing to it.
    @ObservationIgnored private var cache: PhoneCache
    private let now: @Sendable () -> Date
    /// Increments when the day of ``today`` can be another one, so the screens read it again.
    private var dayMark = 0
    private let passkeys: any PasskeyAuthorizer
    /// The passkey check before a sensitive action of the account.
    let passkeyCheck: PasskeyCheck
    private let transport: PhoneTransport
    @ObservationIgnored private let credentials: PhoneCredentials
    @ObservationIgnored private let defaults: UserDefaults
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
        passkeys: (any PasskeyAuthorizer)? = nil,
        transport: PhoneTransport = PhoneTransport(),
        credentials: PhoneCredentials = .device,
        defaults: UserDefaults = .standard,
        network: MapNetwork? = nil,
        tileRoot: URL? = nil,
        exports: ExportFiles? = nil
    ) {
        let base = cacheDirectory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
                .appendingPathComponent("phone-cache", isDirectory: true)
            ?? FileManager.default.temporaryDirectory.appendingPathComponent("phone-cache", isDirectory: true)
        caches = AccountCaches(root: base)
        cache = caches.cache(scope: "demo")
        let store = OfflineTileStore(root: tileRoot)
        tileStore = store
        packDownloader = OfflinePackDownloader(store: store)
        self.now = now
        self.transport = transport
        self.credentials = credentials
        self.defaults = defaults
        mapNetwork = network ?? MapNetwork()
        self.exports = exports ?? ExportFiles()
        let authorizer = passkeys ?? Self.systemPasskeys()
        self.passkeys = authorizer
        passkeyCheck = PasskeyCheck(passkeys: authorizer)
        mapNetwork.onChange = { [weak self] in self?.networkChanged() }
    }

    func authService(_ server: URL) -> PasskeyService { PasskeyService(baseURL: server, sender: transport.authSender) }

    /// The requests that ask for the token of a claimed watch code.
    func watchPoller(_ server: URL) -> WatchService { WatchService(serverURL: server, transport: URLSessionTransport(session: transport.session), token: { nil }) }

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

    /// Loads the cache and refreshes from the server, or shows the sign-in screen without a session.
    func start() async {
        exports.removeEarlier()
        if let server = credentials.serverURL, let stored = credentials.session {
            beginSession(api: PhoneAPI(baseURL: server, token: stored.token, session: transport.session), session: stored, mode: .live)
            removeOtherCaches()
            loadCache()
            await refreshDocuments()
            await identifySession()
        } else {
            endSession()
        }
        await loadOfflinePacks()
    }

    /// Shows the demo data. The sign-in screen offers this choice.
    func startDemo() {
        guard mode == .signedOut else { return }
        loadDemo()
    }

    /// Drops the demo data and shows the sign-in screen.
    func leaveDemo() {
        guard mode == .demo else { return }
        accountWillChange()
        endSession()
    }

    /// Empties the store, so the app shows the sign-in screen and no value of an earlier account or of the demo.
    private func endSession() {
        clearState()
        beginSession(api: nil, session: nil, mode: .signedOut)
        sync = .idle
        sharedStateDidChange()
    }

    /// Stores the address and the token, clears the cache and loads the account.
    ///
    /// After the first refresh the phone asks `GET /auth/session` for the account, because the watch relay
    /// accepts only recordings of that account. Without an answer, each later good refresh asks again.
    /// The plan edits and the watch record of each earlier account wait in the folder of that account until the phone
    /// knows the account.
    func connect(server: String, token: String) async -> Bool {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        let stored = StoredSession(token: trimmed, method: .manual)
        guard credentials.save(server: server, session: stored), let url = credentials.serverURL else {
            errorMessage = "Address or token not valid"
            return false
        }
        leaveAccount()
        // These revokes are right for each account of the new token. The handoff goes on when the account is the same.
        if let api { Self.revokeOnLeave(watchLink.unrevokedIds, through: api) }
        let left = session?.userId == nil ? leftSession : session.flatMap { session in api.map { (session.ownerScope, $0) } }
        storageFailures = [:]
        clearCache(keepingPendingOf: .everyAccount)
        clearState()
        beginSession(api: PhoneAPI(baseURL: url, token: trimmed, session: transport.session), session: stored, mode: .live)
        leftSession = left
        await refreshDocuments()
        await identifySession()
        return true
    }

    /// Forgets the address, the token and the cache, and shows the sign-in screen.
    func disconnect() {
        leaveAccount()
        storageFailures = [:]
        if !credentials.clear() {
            storageFailures["credentials"] = "The session token is still in the Keychain"
        }
        clearCache(keepingPendingOf: .noAccount)
        endSession()
    }

    /// Removes the values of the account that other parts of the system can read: the widgets and the exported files.
    private func leaveAccount() {
        accountWillChange()
        cancelDownloads()
        exports.accountWillChange()
    }

    /// Ends the session on the server without waiting for the answer, then forgets it on this iPhone.
    func signOut() {
        revokeLeftSession(unless: nil)
        if let token = session?.token, let api {
            let service = authService(api.baseURL)
            let openSessionIds = watchLink.record.openSessionIds
            let background = BackgroundTask(name: "Leveret sign-out")
            background.begin()
            Task {
                // Only this session can revoke them, and the logout ends it.
                _ = await Self.revoke(openSessionIds, through: api, within: .seconds(3))
                try? await service.logout(token: token)
                background.end()
            }
        }
        disconnect()
    }

    /// Revokes the watch sessions of an account that this iPhone leaves. There is one try, because the phone keeps
    /// neither the token nor the record of that account.
    private static func revokeOnLeave(_ ids: Set<String>, through api: PhoneAPI) {
        guard !ids.isEmpty else { return }
        let background = BackgroundTask(name: "Leveret watch revoke")
        background.begin()
        Task {
            _ = await revoke(ids, through: api, within: .seconds(3))
            background.end()
        }
    }

    /// Revokes the open watch sessions of ``leftSession``, unless its account has the cache `scope`.
    private func revokeLeftSession(unless scope: String?) {
        guard let left = leftSession else { return }
        leftSession = nil
        guard left.scope != scope, let record = watchRecord(scope: left.scope) else { return }
        Self.revokeOnLeave(record.openSessionIds, through: left.api)
    }

    /// Revokes the sessions at the same time, and cancels each request without an answer after `limit`.
    ///
    /// Returns the sessions that are gone. A session that the server does not know is gone too.
    nonisolated private static func revoke(_ ids: Set<String>, through api: PhoneAPI, within limit: Duration) async -> Set<String> {
        guard !ids.isEmpty else { return [] }
        let requests = Task {
            await withTaskGroup(of: String?.self) { group in
                for id in ids {
                    group.addTask {
                        do throws(PhoneAPIError) {
                            _ = try await api.revokeSession(id: id)
                            return id
                        } catch {
                            return error == .notFound ? id : nil
                        }
                    }
                }
                var gone: Set<String> = []
                for await id in group { if let id { gone.insert(id) } }
                return gone
            }
        }
        let deadline = Task {
            try await Task.sleep(for: limit)
            requests.cancel()
        }
        let gone = await requests.value
        deadline.cancel()
        return gone
    }

    // MARK: Passkeys

    /// Signs in with a passkey of the relying party.
    ///
    /// With `immediateOnly`, the system shows no sheet when this iPhone has no passkey, and the outcome is `noLocalPasskey`.
    func signInWithPasskey(immediateOnly: Bool) async -> PasskeySignInOutcome {
        guard let server = credentials.defaultServerURL else { return .unavailable("This build has no server address.") }
        let attempt = authAttempts.begin(sessionEpoch: sessionEpoch)
        defer { authAttempts.end(attempt) }
        let service = authService(server)
        let options: PasskeyLoginOptions
        do {
            options = try PasskeyWire.loginOptions(from: try await service.loginOptions())
        } catch let error as PasskeyWireError {
            return isCurrent(attempt) ? .failed(error.message) : .cancelled
        } catch {
            return isCurrent(attempt) ? .failed(Self.message(error)) : .cancelled
        }
        guard isCurrent(attempt) else { return .cancelled }
        let assertion: PasskeyAssertion
        do {
            assertion = try await passkeys.assert(
                challenge: options.challenge, relyingParty: options.relyingParty, allowedCredentials: options.allowedCredentials,
                userVerification: options.userVerification, immediateOnly: immediateOnly
            )
        } catch {
            guard isCurrent(attempt) else { return .cancelled }
            switch error {
            case .notAvailable: return .unavailable(PasskeyCheckProblem.notInThisBuild)
            case .notOnThisDevice: return .noLocalPasskey
            case .cancelled: return .cancelled
            case let .failed(text): return .failed(text)
            }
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
        guard let server = credentials.defaultServerURL else { return .unavailable("This build has no server address.") }
        let attempt = authAttempts.begin(sessionEpoch: sessionEpoch)
        defer { authAttempts.end(attempt) }
        let service = authService(server)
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
            case .notAvailable: return .unavailable(PasskeyCheckProblem.notInThisBuild)
            case .cancelled, .notOnThisDevice: return .cancelled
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
    /// A new session of the same account keeps the plan edits that are not on the server yet, and the watch record.
    /// The watch sessions that wait for a revoke on another account get one try with the token of that account.
    ///
    /// A session of an attempt that is no longer current changes nothing on this iPhone. The phone ends that
    /// session on the server without waiting for the answer.
    private func adopt(_ auth: AuthSession, server: URL, method: StoredSession.Method, attempt: AuthAttempt) async -> PasskeySignInOutcome {
        guard isCurrent(attempt) else {
            let token = auth.sessionToken
            let service = authService(server)
            Task.detached { try? await service.logout(token: token) }
            return .cancelled
        }
        let stored = StoredSession(
            token: auth.sessionToken, userId: auth.userId, deviceId: auth.deviceId, expiresAtMs: auth.expiresAt, method: method
        )
        guard credentials.save(server: server.absoluteString, session: stored) else {
            return .failed("The Keychain refused the session.")
        }
        if session?.userId != stored.userId {
            leaveAccount()
            if let api { Self.revokeOnLeave(watchLink.record.openSessionIds, through: api) }
        }
        revokeLeftSession(unless: stored.ownerScope)
        storageFailures = [:]
        clearCache(keepingPendingOf: .account(scope: stored.ownerScope))
        clearState()
        beginSession(api: PhoneAPI(baseURL: server, token: auth.sessionToken, session: transport.session), session: stored, mode: .live)
        await refresh()
        return .signedIn
    }

    /// Asks `GET /auth/session` for the account and the device of a session without an account, and stores them.
    ///
    /// The cache, the stored session and the session in memory change their owner together or not at all. A stored
    /// session with another owner than the cache makes the next start remove the cache. After a failure the session
    /// stays without an account, and the next good refresh tries again.
    private func identifySession() async {
        guard let current = session, current.userId == nil, let server = api?.baseURL else { return }
        let epoch = sessionEpoch
        let info: SessionInfo
        do {
            info = try await authService(server).session(token: current.token)
        } catch {
            if error == .unauthorized, epoch == sessionEpoch { signInRequired = true }
            return
        }
        guard epoch == sessionEpoch, session == current else { return }
        let identified = current.identified(userId: info.userId, deviceId: info.deviceId, expiresAtMs: info.expiresAt)
        // The move prefers the file of the session, so that file gets the values of the account first.
        if let record = watchRecord(scope: identified.ownerScope) {
            watchLink.record = record.joined(with: watchLink.record, isPaired: watch != nil)
            persistHandoff()
        }
        guard moveCache(from: current, to: identified) else { return }
        guard credentials.update(identified) else {
            storageFailures["credentials"] = "The session is not stored on this iPhone"
            moveCache(from: identified, to: current)
            return
        }
        storageFailures["credentials"] = nil
        moveWifiChoice(from: current, to: identified)
        session = identified
        startPackSession(identified)
        revokeLeftSession(unless: identified.ownerScope)
        removeOtherCaches()
        bridges?.sessionChanged()
        // The watch can report before the phone knows its account. That receipt counts now.
        if let status = watchLink.status { setWatchStatus(status) }
        if hasUnsentPlanEdits {
            await refreshDocuments()
        } else if let api {
            await readSessions(api, epoch: epoch)
        }
        await loadOfflinePacks()
    }

    /// Gives the cache of the owner `old` to the owner `new`. Returns `false` when the file system refused the move.
    ///
    /// After a refusal the cache stays in use in its folder, so no change is lost and the storage warning stays off.
    @discardableResult
    private func moveCache(from old: StoredSession, to new: StoredSession) -> Bool {
        do {
            try caches.move(from: old.ownerScope, to: new.ownerScope, pending: Self.pendingKeys)
        } catch {
            log(.failed, Self.reason(error))
            return false
        }
        cache = caches.cache(scope: new.ownerScope)
        return true
    }

    /// Gives the Wi-Fi choice of the session `old` to the account that the server named.
    private func moveWifiChoice(from old: StoredSession, to identified: StoredSession) {
        if let wifiOnlyChoice {
            defaults.set(wifiOnlyChoice, forKey: Self.wifiOnlyKey(identified))
        } else {
            wifiOnlyChoice = storedWifiOnly(identified)
            enforceWiFiRule()
        }
        defaults.removeObject(forKey: Self.wifiOnlyKey(old))
    }

    private static func message(_ error: any Error) -> String {
        switch error as? PasskeyServiceError {
        case .unauthorized: "The passkey was not accepted."
        case let .rejected(text): text
        case .rateLimited: "Too many requests. Try again later."
        case let .unavailable(text): text
        case nil: error.localizedDescription
        }
    }

    /// Fetches every document. After a good refresh, a session without an account asks the server for its account.
    ///
    /// The end of a pull gesture or of a screen cancels the task of the caller. The refresh has its own task, so it goes on.
    func refresh() async {
        await Task {
            await refreshDocuments()
            if case .synced = sync { await identifySession() }
        }.value
    }

    /// Fetches every document. A document that fails keeps its local copy.
    ///
    /// A response never replaces a value of a later write or of a later refresh. When a write overtook the newest
    /// refresh, the phone fetches again.
    private func refreshDocuments() async {
        guard let api else {
            sync = .synced(now())
            sharedStateDidChange()
            return
        }
        let epoch = sessionEpoch
        sync = .syncing
        refreshedAt = now()
        // The server gives today and the days of the plan in the stored time zone, so the zone goes first.
        await sendTimeZone(api, epoch: epoch)
        guard epoch == sessionEpoch else { return }
        await migratePlanEdits(api, epoch: epoch)
        guard epoch == sessionEpoch else { return }
        var overtaken = true
        var readForOtherFacts = false
        // Another client that writes all the time must not keep the refresh busy.
        var readsLeft = 3
        while overtaken {
            let number = versions.beginRefresh()
            sync = .syncing
            readsLeft -= 1
            guard let dropped = await refreshOnce(api, number: number, epoch: epoch, canReadAgain: readsLeft > 0) else { return }
            // A change on the server between two answers gives a prediction for other facts. One more read settles that.
            let hasOtherFacts = !readForOtherFacts && versions.version(of: .prediction) == number && prediction == nil
            if hasOtherFacts { readForOtherFacts = true }
            overtaken = (dropped || hasOtherFacts) && versions.isLatest(refresh: number)
        }
        if case .synced = sync { await readSessions(api, epoch: epoch) }
        guard epoch == sessionEpoch else { return }
        await loadOfflinePacks()
    }

    /// Runs the refresh `number`. Returns `nil` when the session changed.
    ///
    /// Else it returns `true` when the phone dropped a response because of a later write or a later refresh, or because
    /// another client changed the account between the answers. Without `canReadAgain`, the phone then keeps the earlier totals.
    private func refreshOnce(_ api: PhoneAPI, number: Int, epoch: Int, canReadAgain: Bool) async -> Bool? {
        let range = scheduleRange
        async let accountResult = Self.runsAndTotals(api)
        async let nextResult = Self.attempt { () async throws(PhoneAPIError) in try await api.nextRuns() }
        async let setResult = Self.attempt { () async throws(PhoneAPIError) in try await api.preparedRunSet() }
        async let scheduleResult = Self.attempt { () async throws(PhoneAPIError) in try await api.scheduledRuns(from: range.from, to: range.to) }
        async let libraryResult = Self.attempt { () async throws(PhoneAPIError) in try await api.workoutLibrary() }
        async let shoesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.shoes() }
        async let routesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.routes() }
        async let stretchesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.stretches() }
        async let settingsResult = Self.attempt { () async throws(PhoneAPIError) in try await api.settings() }
        async let planResult = Self.attempt { () async throws(PhoneAPIError) in try await api.plan() }

        let results = (
            account: await accountResult, next: await nextResult, shoes: await shoesResult, routes: await routesResult,
            stretches: await stretchesResult, settings: await settingsResult, plan: await planResult,
            set: await setResult, schedule: await scheduleResult, library: await libraryResult
        )
        guard epoch == sessionEpoch else { return nil }

        var intake = Intake(number: number)
        let known = Dictionary(runs.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let runList = results.account.runs.map { $0.mapItems { $0.isIncomplete == true ? $0.completed(from: known[$0.id]) : $0 } }
        // The prediction of this answer belongs to these runs, also when a later write keeps them out of the list.
        let answeredRuns = runList.map { $0.items(keeping: runs) }
        applyList(runList, .runs, earlier: runs, &intake) { setRuns($0.sorted { $0.startedAt > $1.startedAt }) }
        applySchedule(results.schedule, range, &intake)
        applyLibrary(results.library, &intake)
        if let totals = results.account.totals {
            if totals.areOfOneMoment {
                apply(totals.fitness, .fitness, &intake) { fitnessReport = $0; persist($0, "fitness", version: number) }
                apply(totals.records, .records, &intake) { recordsReport = $0; persist($0, "records", version: number) }
            } else if canReadAgain {
                intake.overtaken = true
            }
            applyPrediction(totals.prediction, runs: (try? answeredRuns.get()).map(RunRecord.predictionDigest) ?? runsDigest, &intake)
        }
        applyList(results.shoes, .shoes, earlier: shoes, &intake) {
            newItemIds.forget(Set(shoes.map(\.id)).subtracting($0.map(\.id)))
            shoes = $0
            persist(shoes, "shoes")
        }
        var fetchedRoutes = false
        applyList(results.routes, .routes, earlier: routes, &intake) {
            newItemIds.forget(Set(routes.map(\.id)).subtracting($0.map(\.id)))
            routes = $0
            persist(routes, "routes")
            fetchedRoutes = true
        }
        // The documents of the watch follow the lists, which name the unreadable runs and routes.
        applyPrepared(next: results.next, set: results.set, &intake)
        applyList(results.stretches, .stretches, earlier: stretches, &intake) { stretches = $0; persist(stretches, "stretches") }
        apply(results.settings, .settings, &intake) { settings = $0; lostSettings = []; persist(settings, "settings") }
        applyPlan(results.plan, &intake)
        askedPrediction = predictionFacts
        if intake.failures.isEmpty, !intake.overtaken { planNeedsRead = false }

        if intake.failures.contains(.unauthorized) { signInRequired = true }
        if versions.isLatest(refresh: number) {
            if let failure = intake.failures.first(where: { $0 != .cancelled }) {
                sync = .offline(cache.load([RunRecord].self, key: "runs")?.savedAt)
                log(.failed, failure.message)
            } else if !intake.failures.isEmpty {
                sync = settledSync
            } else if !intake.overtaken {
                sync = .synced(now())
                signInRequired = false
                log(.refreshed, "\(runs.count) runs, \(upcomingRuns.count) planned")
            }
        }
        sharedStateDidChange()
        bridges?.accountDocumentsChanged()
        if fetchedRoutes { await pruneOrphanPacks(routeIds: Set(routes.map(\.id)).union(unreadableIds[.routes] ?? [])) }
        guard epoch == sessionEpoch else { return nil }
        return intake.overtaken
    }

    /// The runs with the totals that follow from them.
    private struct AccountRuns: Sendable {
        struct Totals: Sendable {
            let fitness: Result<FitnessReport, PhoneAPIError>
            let records: Result<RecordsReport, PhoneAPIError>
            let prediction: Result<PredictionDocument, PhoneAPIError>

            /// `false` when both answers name a change number of the store and the numbers differ.
            var areOfOneMoment: Bool {
                guard let first = (try? fitness.get())?.changeSeq, let last = (try? records.get())?.changeSeq else { return true }
                return first == last
            }
        }

        let runs: Result<ListAnswer<RunRecord>, PhoneAPIError>
        /// `nil` when the runs did not arrive. The phone then asks for no totals, because it cannot take them.
        let totals: Totals?
    }

    /// Reads the fitness, then the runs, then the records.
    ///
    /// The fitness and the records name the change number of the store. With one number in the first and the last answer,
    /// no client changed the runs between them, so the runs belong to these totals. An older server names no number. Its
    /// fitness is read after the runs, because a change between the answers else gives new runs with an old load.
    private nonisolated static func runsAndTotals(_ api: PhoneAPI) async -> AccountRuns {
        let fitness = { @Sendable () async in await attempt { () async throws(PhoneAPIError) in try await api.fitness() } }
        let first = await fitness()
        let runs = await attempt { () async throws(PhoneAPIError) in try await api.runs() }
        guard case .success = runs else { return AccountRuns(runs: runs, totals: nil) }
        let isOlderServer = if case let .success(report) = first { report.changeSeq == nil } else { false }
        async let second = isOlderServer ? fitness() : first
        async let records = attempt { () async throws(PhoneAPIError) in try await api.records() }
        async let prediction = attempt { () async throws(PhoneAPIError) in try await api.prediction() }
        return AccountRuns(runs: runs, totals: .init(fitness: await second, records: await records, prediction: await prediction))
    }

    // MARK: Runs

    /// Returns the samples of a run: from memory, from the cache, or from the server.
    ///
    /// The samples always belong to the summary in ``runs``: both have the same change sequence. Without a
    /// connection, a run whose samples on this iPhone are older than its summary has no detail.
    func detail(for runId: String) async -> RunDetail? {
        guard let run = run(id: runId) else { return nil }
        if let held = heldDetail(of: run) { return held }
        guard let api else {
            let detail = DemoSeed.detail(for: run, steps: runPlans[runId] ?? [], route: routes.first)
            details[runId] = detail
            return detail
        }
        let epoch = sessionEpoch
        // A write or a refresh can change the run during the request. Then the answer is older than the summary.
        for _ in 0..<3 {
            guard var fetched = try? await api.runDetail(id: runId) else { return epoch == sessionEpoch ? unlinkedDetail(of: runId) : nil }
            guard epoch == sessionEpoch, let current = self.run(id: runId) else { return nil }
            serverRead([runId], .runs)
            guard fetched.run.changeSeq >= current.changeSeq else { continue }
            fetched = completed(fetched)
            details[runId] = fetched
            persist(fetched, Self.detailKey(runId))
            if fetched.run.changeSeq > current.changeSeq, replaceRun(fetched.run) { Task { await refresh() } }
            return fetched
        }
        return nil
    }

    /// The held samples of a run whose plan is not in the held detail, for a phone without a connection.
    private func unlinkedDetail(of runId: String) -> RunDetail? {
        run(id: runId).flatMap(heldSamples)
    }

    /// The samples and the plan in memory or in the cache that belong to the summary `run`, or `nil`.
    ///
    /// A detail that an earlier build stored has no plan, so a run with a scheduled run then needs a new read.
    private func heldDetail(of run: RunRecord) -> RunDetail? {
        guard let held = heldSamples(of: run) else { return nil }
        return api == nil || held.planned?.scheduledRunId == run.scheduledRunId ? held : nil
    }

    private func heldSamples(of run: RunRecord) -> RunDetail? {
        guard var held = storedDetail(of: run.id), held.run.changeSeq == run.changeSeq else { return nil }
        // The list can have a best power that the server could not read before, without a new change sequence.
        held.run = run
        details[run.id] = held
        return held
    }

    /// The last detail of the run in memory or in the cache, also when it is older than the summary.
    private func storedDetail(of runId: String) -> RunDetail? {
        details[runId] ?? (mode == .live ? cache.load(RunDetail.self, key: Self.detailKey(runId))?.value : nil)
    }

    /// The summary `served` with the best powers that this phone has. An answer for one run does not name what is missing in it.
    private func completed(_ served: RunRecord) -> RunRecord {
        guard let held = run(id: served.id), served.hasSameRange(as: held) else { return served }
        var run = served.completed(from: held)
        run.isIncomplete = held.isIncomplete
        return run
    }

    /// The detail `served` with the best powers and the steps that this phone has for the same recorded range.
    private func completed(_ served: RunDetail) -> RunDetail {
        var detail = served
        detail.run = completed(served.run)
        guard detail.run.isIncomplete == true, let earlier = storedDetail(of: served.id), earlier.run.hasSameRange(as: detail.run) else { return detail }
        let held = Set(detail.stepResults.map(\.stepIndex))
        detail.stepResults = (detail.stepResults + earlier.stepResults.filter { !held.contains($0.stepIndex) }).sorted { $0.stepIndex < $1.stepIndex }
        return detail
    }

    /// Records that the server could read these items, so a later answer without them deletes them.
    private func serverRead(_ ids: [String], _ document: AccountVersions.Document) {
        guard let unreadable = unreadableIds[document], !unreadable.isDisjoint(with: ids) else { return }
        setUnreadable(unreadable.subtracting(ids), document)
    }

    /// Stores the identifiers that the server could not read, so the notice is there after a restart without a connection.
    private func setUnreadable(_ ids: Set<String>, _ document: AccountVersions.Document) {
        guard unreadableIds[document] ?? [] != ids else { return }
        unreadableIds[document] = ids
        persist(unreadableIds, "unreadable")
    }

    /// The number of items of a list that the server could not read.
    func unreadableCount(_ document: AccountVersions.Document) -> Int { unreadableIds[document]?.count ?? 0 }

    /// Gives the samples `held` to the summary `updated` from an edit, in memory and in the cache.
    ///
    /// The samples belong to it only when the edit left the measured values equal and the list has the summary.
    private func keepDetail(_ held: RunDetail, for updated: RunRecord) {
        guard held.run.measured == updated.measured, run(id: updated.id) == updated else { return }
        var detail = held
        detail.run = updated
        details[updated.id] = detail
        persist(detail, Self.detailKey(updated.id))
    }

    /// Sends the edit of a run that the runner opened as `opened`.
    ///
    /// The version of a run also changes without an edit, for example after a new zone calculation. After a conflict the
    /// phone reads the run again, and it sends the edit again when no other device changed an edited field.
    ///
    /// After an edit without an answer, the phone does not know the run of the server. It reads the run first, so a value
    /// that the runner took back does not stay on the server.
    func save(_ edit: RunEdit, of opened: RunRecord) async -> RunSave {
        let epoch = sessionEpoch
        var (edit, base) = (edit, opened)
        var isBaseOld = lostRunEdits[opened.id] != nil
        for _ in 0..<Self.runSaveAttempts {
            if isBaseOld, let api {
                let newer: RunRecord
                do { newer = try await api.runDetail(id: base.id).run } catch {
                    fail(error, epoch: epoch)
                    return .notSaved
                }
                guard epoch == sessionEpoch else { return .notSaved }
                storeEdited(newer)
                let after = RunEdit(newer)
                let lost = lostRunEdits.removeValue(forKey: base.id)
                let before = lost.map { RunEdit(base).confirming($0, in: after) } ?? RunEdit(base)
                guard edit.conflicts(opened: before, newer: after).isEmpty else { return .changedElsewhere(newer) }
                (edit, base) = (edit.onTop(of: after, opened: before), newer)
            }
            let patch = edit.patch(from: base)
            guard !patch.isEmpty else { return .saved }
            let updated: RunRecord
            do {
                updated = try await api?.updateRun(id: base.id, patch: patch) ?? patch.applied(to: run(id: base.id) ?? base)
            } catch .conflict {
                guard epoch == sessionEpoch else { return .notSaved }
                isBaseOld = true
                continue
            } catch {
                if error.isUncertain, epoch == sessionEpoch {
                    lostRunEdits[base.id] = LostRunEdit(edit: edit, fields: edit.changes(from: RunEdit(base)))
                }
                fail(error, epoch: epoch)
                return .notSaved
            }
            guard epoch == sessionEpoch else { return .notSaved }
            storeEdited(updated)
            log(.edited, updated.displayTitle)
            return .saved
        }
        fail(.conflict, epoch: epoch)
        return .notSaved
    }

    /// The number of times that the phone sends one edit while the run keeps changing.
    private static let runSaveAttempts = 3

    /// Stores the present values of a run from the server, which another client can have edited or trimmed.
    private func storeEdited(_ served: RunRecord) {
        serverRead([served.id], .runs)
        let updated = completed(served)
        let held = run(id: updated.id).flatMap(heldSamples)
        if replaceRun(updated) { Task { await refresh() } }
        if let held { keepDetail(held, for: updated) }
    }

    /// Deletes a run on the server and on the phone.
    @discardableResult
    func deleteRun(id: String) async -> Bool {
        let epoch = sessionEpoch
        if let api {
            do { try await api.deleteRun(id: id) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        }
        let deleted = run(id: id)
        recordWrite(.runs)
        serverRead([id], .runs)
        setRuns(runs.filter { $0.id != id })
        details[id] = nil
        demoOriginals[id] = nil
        removeCached(Self.detailKey(id))
        log(.deleted, deleted?.displayTitle ?? id)
        if api != nil {
            Task { await refresh() }
        } else if let deleted {
            rebuildDemoTotals(shoeId: deleted.shoeId, addedMeters: -deleted.distanceM)
        }
        sharedStateDidChange()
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

    /// Trims the run that the runner saw as `seen` to `range` on its original timeline. Returns `true` when the run has the range.
    @discardableResult
    func trimRun(_ seen: RunDetail, to range: RunTrimRange) async -> Bool {
        let trimmed: RunDetail
        if let api {
            guard let stored = await setRange(range, of: seen, api: api) else { return false }
            trimmed = stored
        } else {
            guard let current = details[seen.id] else { return false }
            var original = demoOriginals[seen.id] ?? current
            original.stepResults = stepResults(for: original)
            original.run = original.run.withEdits(of: current.run)
            demoOriginals[seen.id] = original
            trimmed = DemoSeed.trimmed(original, to: range)
        }
        storeDetail(trimmed)
        log(.edited, "Trimmed \(trimmed.run.displayTitle)")
        return true
    }

    /// Restores the original samples of the trimmed run that the runner saw as `seen`. Returns `true` when the run is whole.
    @discardableResult
    func restoreRun(_ seen: RunDetail) async -> Bool {
        let restored: RunDetail
        if let api {
            guard let stored = await setRange(nil, of: seen, api: api) else { return false }
            restored = stored
        } else {
            guard var original = demoOriginals.removeValue(forKey: seen.id) else { return false }
            if let current = run(id: seen.id) { original.run = original.run.withEdits(of: current) }
            restored = original
        }
        storeDetail(restored)
        log(.edited, "Restored \(restored.run.displayTitle)")
        return true
    }

    /// Sends the kept range of a run, or `nil` for the full run, and returns the run with that range.
    ///
    /// The change number of a run also goes up without a new range. After a conflict the phone reads the run again, and it
    /// sends the range again while the run has the range that the runner saw. The phone never replaces the range of another
    /// device: it shows the newer run and the conflict.
    private func setRange(_ wanted: RunTrimRange?, of seen: RunDetail, api: PhoneAPI) async -> RunDetail? {
        let epoch = sessionEpoch
        var base = seen.run.changeSeq
        do throws(PhoneAPIError) {
            for _ in 0..<Self.runSaveAttempts {
                do {
                    let stored = try await api.setRange(wanted, ofRun: seen.id, baseChangeSeq: base)
                    return epoch == sessionEpoch ? stored : nil
                } catch .conflict {
                    guard epoch == sessionEpoch else { return nil }
                }
                let newer = try await api.runDetail(id: seen.id)
                guard epoch == sessionEpoch else { return nil }
                if newer.trim == wanted { return newer }
                guard newer.trim == seen.trim else {
                    storeDetail(newer)
                    break
                }
                base = newer.run.changeSeq
            }
            throw .conflict
        } catch {
            fail(error, epoch: epoch)
            return nil
        }
    }

    // MARK: Shoes

    @discardableResult
    func addShoe(brand: String, model: String, limitKm: Double?) async -> Bool {
        let epoch = sessionEpoch
        let content = PhoneAPI.NewShoe(brand: brand, model: model, limitKm: limitKm)
        let shoe: ShoeRecord
        if let api {
            do { shoe = try await api.createShoe(content, id: newItemIds.id(for: content)) } catch {
                if case .conflict = error, epoch == sessionEpoch { newItemIds.finish(content) }
                return fail(error, epoch: epoch)
            }
            guard epoch == sessionEpoch else { return false }
            newItemIds.finish(content)
        } else {
            shoe = ShoeRecord(
                id: "demo-shoe-\(shoes.count + 1)", brand: brand, model: model, customName: nil, startingKm: 0,
                limitKm: limitKm, loggedKm: 0, defaultFamilies: [], retiredAt: nil, changeSeq: 0
            )
        }
        // A refresh after a lost answer can have the shoe.
        shoes.removeAll { $0.id == shoe.id }
        shoes.append(shoe)
        serverRead([shoe.id], .shoes)
        recordWrite(.shoes)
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
            serverRead([id], .shoes)
            recordWrite(.shoes)
        } else if let index = shoes.firstIndex(where: { $0.id == id }) {
            if let name = patch.customName { shoes[index].customName = name }
            if let limit = patch.limitKm { shoes[index].limitKm = limit }
            if let retired = patch.retiredAt { shoes[index].retiredAt = retired }
        }
        persist(shoes, "shoes")
        return true
    }

    // MARK: Settings and watch

    /// Stores a change that starts from the present settings. A refusal shows an alert.
    @discardableResult
    func saveSettings(_ changed: SettingsRecord) async -> Bool {
        let epoch = sessionEpoch
        switch await saveSettings(changed, from: settings) {
        case .saved: return true
        case .changedElsewhere: return fail(.conflict, epoch: epoch)
        case .notSaved: return false
        }
    }

    /// Stores the values of `changed` that differ from `base`, the settings that the runner saw.
    ///
    /// When another device changed the settings since then, the change goes again by itself, unless both changed the same value.
    func saveSettings(_ changed: SettingsRecord, from base: SettingsRecord) async -> SettingsSave {
        let epoch = sessionEpoch
        guard let api else {
            settings = changed
            settingsDidChange()
            return .saved
        }
        let seen = [base] + lostSettings
        let fields = changed.changes(from: seen)
        guard !fields.isEmpty else { return .saved }
        let before = settings
        var newer = base
        do throws(PhoneAPIError) {
            for attempt in 1...3 {
                do throws(PhoneAPIError) {
                    let saved = try await api.updateSettings(SettingsPatch(changed, fields, baseChangeSeq: newer.changeSeq))
                    guard epoch == sessionEpoch else { return .notSaved }
                    settings = saved
                    break
                } catch {
                    guard error == .conflict else { throw error }
                    newer = try await api.settings()
                    guard epoch == sessionEpoch else { return .notSaved }
                    let isContested = !changed.contested(fields, by: newer, seen: seen).isEmpty
                    guard isContested || attempt == 3 else { continue }
                    settings = newer
                    settingsDidChange()
                    if newer.givesOtherTargets(than: before) { Task { await refresh() } }
                    if isContested { return .changedElsewhere }
                    throw error
                }
            }
        } catch {
            if error.isUncertain, epoch == sessionEpoch { lostSettings.append(changed) }
            _ = fail(error, epoch: epoch)
            return .notSaved
        }
        settingsDidChange()
        // The server makes the targets of the prepared runs again, and another active source changes each run and each total.
        if !fields.isDisjoint(with: SettingsRecord.Field.ofTargets) || settings.givesOtherTargets(than: before) { Task { await refresh() } }
        return .saved
    }

    /// Stores settings that came from a write or a read after a refusal, and tells the widget and the watch.
    private func settingsDidChange() {
        if api != nil {
            lostSettings = []
            recordWrite(.settings)
        }
        persist(settings, "settings")
        sharedStateDidChange()
        bridges?.accountDocumentsChanged()
    }

    /// The proposal to change the critical power in use to the fit of the phone, or `nil`. The fit has the active source.
    var cpProposal: CpProposal? {
        let current = shownCp
        return CpConsent.proposal(
            fittedWatts: cpFit?.cpWatts, fittedSource: activePowerSource, currentWatts: current?.watts, currentSource: current?.source,
            keptFittedWatts: keptCpFit
        )
    }

    /// Sets the fitted critical power as the manual value with `PATCH /settings`.
    @discardableResult
    func acceptCp(_ proposal: CpProposal) async -> Bool {
        var changed = settings
        changed.cpMode = .manual
        changed.manualCpWatts = Double(proposal.fittedWatts)
        changed.manualCpSource = fitnessReport?.powerSource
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

    /// Takes the sessions of the server. The paired watch follows them, so a pairing or an unpairing on the web shows here.
    ///
    /// `seen` is the watch at the start of the request. A pairing of this phone during the request is newer than the answer.
    /// Before the server named the account, the phone does not know which sessions wait for a revoke, so it takes no watch.
    private func takeSessions(_ sessions: [AccountSession], seen: WatchLink?) {
        accountSessions = sessions
        guard session?.userId != nil, watch == seen, !watchLink.isPairing, watchLink.pendingHandoff == nil else { return }
        let watches = sessions.filter { $0.scope == .watch && !watchLink.unrevokedIds.contains($0.id) }
        if var listed = watch, let session = watches.first(where: { $0.id == listed.deviceId }) {
            // The server extends a session that is in use, so the end moves.
            guard let expiresAt = session.expiresAt, expiresAt != listed.expiresAt else { return }
            listed.expiresAt = expiresAt
            watch = listed
        } else {
            // A session that is gone before its end was revoked on another device.
            let hasExpired = WatchPairingPlan.hasEnded(expiresAtMs: watch?.expiresAt, nowMs: nowMs)
            let wasRevoked = watch != nil && !hasExpired
            guard let newest = watches.max(by: { $0.createdAt < $1.createdAt }) else { return forgetWatch(declinesPairing: wasRevoked) }
            if wasRevoked {
                setAutoPairDeclined(true)
            } else if let declinedAtMs = watchLink.autoPairDeclinedAtMs, newest.createdAt > declinedAtMs {
                setAutoPairDeclined(false)
            }
            watch = WatchLink(deviceId: newest.id, deviceLabel: newest.label, expiresAt: newest.expiresAt)
        }
        persist(watch, "watch")
        sharedStateDidChange()
    }

    /// Sends the waiting revokes, then reads the sessions for the pairing of the watch. After a failure, the pairing
    /// stays as it is.
    private func readSessions(_ api: PhoneAPI, epoch: Int) async {
        guard session?.userId != nil else { return }
        await sendRevokes()
        guard epoch == sessionEpoch else { return }
        let seen = watch
        guard let sessions = try? await api.accountSessions(), epoch == sessionEpoch else { return }
        takeSessions(sessions, seen: seen)
        bridges?.watchSessionsRead()
    }

    /// Fetches the sessions and the deletion state. The demo builds them from the local data.
    func loadAccount() async {
        let epoch = sessionEpoch
        let seenWatch = watch
        guard let api else {
            if accountSessions.isEmpty { accountSessions = DemoSeed.sessions(now: now(), watch: watch) }
            if deletion == nil { deletion = AccountDeletionStatus(scheduledFor: nil, counts: localCounts) }
            return
        }
        async let sessionsResult = Self.attempt { () async throws(PhoneAPIError) in try await api.accountSessions() }
        async let deletionResult = Self.attempt { () async throws(PhoneAPIError) in try await api.deletionStatus() }
        async let archivesResult = Self.attempt { () async throws(PhoneAPIError) in try await api.exportArchives() }
        let results = (sessions: await sessionsResult, deletion: await deletionResult, archives: await archivesResult)
        guard epoch == sessionEpoch else { return }
        switch results.sessions {
        case let .success(sessions):
            takeSessions(sessions, seen: seenWatch)
            bridges?.watchSessionsRead()
        case let .failure(error): fail(error, epoch: epoch)
        }
        switch results.deletion {
        case let .success(status): deletion = status
        case let .failure(error): fail(error, epoch: epoch)
        }
        switch results.archives {
        case let .success(archives): exportArchives = archives
        // An older server has no archives.
        case .failure(.notFound): exportArchives = nil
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
        let revokesHandoff = watchLink.pendingHandoff?.deviceId == session.id
        if revokesPairedWatch || noWatchLeft { forgetWatch(declinesPairing: true) }
        if revokesHandoff { setAutoPairDeclined(true) }
        // A credential on its way would pair the watch again.
        if revokesPairedWatch || noWatchLeft || revokesHandoff { bridges?.withdrawWatchHandoff() }
        log(.deleted, "Revoked \(session.label)")
        return true
    }

    /// Runs a sensitive action of the account in the present session, with the passkey check that the server can ask for.
    ///
    /// `page` is the page of the button. The action ends when the runner leaves that page during the check.
    private func confirmed<Value: Sendable>(
        on page: UUID?, _ api: PhoneAPI, _ action: () async throws(PhoneAPIError) -> Value
    ) async throws(PhoneAPIError) -> Value {
        guard let token = session?.token else { throw .unauthorized }
        let epoch = sessionEpoch
        do {
            return try await passkeyCheck.run(on: page, in: .init(service: authService(api.baseURL), token: token), action)
        } catch {
            if error == .unauthorized, epoch == sessionEpoch { signInRequired = true }
            throw error
        }
    }

    /// Writes the export archive to a temporary file and returns its URL, or `nil` after a failure. A second tap on a
    /// running export does nothing.
    func exportAccount(on page: UUID? = nil) async -> URL? {
        guard !isExporting else { return nil }
        let epoch = sessionEpoch
        isExporting = true
        defer { if epoch == sessionEpoch { isExporting = false } }
        let data: Data
        if let api {
            do {
                data = try await confirmed(on: page, api) { () async throws(PhoneAPIError) in try await api.exportAccount() }
            } catch {
                fail(error, epoch: epoch)
                return nil
            }
            guard epoch == sessionEpoch else { return nil }
        } else {
            data = DemoSeed.exportArchive(now: now(), runs: runs.count)
        }
        let url: URL
        do {
            url = try exports.write(data, name: "leveret-export-\(today).json")
        } catch {
            errorMessage = "Export not written"
            return nil
        }
        log(.edited, "Exported account data")
        return url
    }

    // MARK: Downloads

    /// `true` when the phone has a server to download from.
    var canDownload: Bool { api != nil }

    /// `true` while a file arrives. The screen then stays on, because the system stops the download of a locked iPhone.
    var isDownloading: Bool { downloads.values.contains { if case .running = $0 { true } else { false } } }

    /// The state of a download, or `nil` for a file that is not on this iPhone.
    func downloadState(_ item: DownloadItem) -> DownloadState? {
        if case let .ready(url) = downloads[item], !exports.isPresent(url) { return nil }
        return downloads[item]
    }

    /// Downloads a file for the share sheet. A second tap on a running download does nothing.
    ///
    /// `page` is the page of the button, for the passkey check that an archive can need.
    func startDownload(_ item: DownloadItem, on page: UUID? = nil) {
        guard let api, downloadTasks[item] == nil else { return }
        let transfer = FileTransfer()
        downloads[item] = .running(received: 0, expected: item.expectedBytes)
        downloadTasks[item] = Task { [exports] in
            let result = await Self.download(exports: exports) { part async throws(PhoneAPIError) in
                try await self.confirmed(on: page, api) { () async throws(PhoneAPIError) in
                    try await api.download(item, with: transfer, to: part)
                }
            } onProgress: { [weak self] in
                self?.downloads[item] = .running(
                    received: transfer.receivedBytes, expected: item.expectedBytes ?? transfer.expectedBytes
                )
            }
            // A cancelled download has no state, and the same file can have a newer download.
            guard let result else { return }
            downloadTasks[item] = nil
            switch result {
            case let .success(url):
                downloads[item] = .ready(url)
                log(.edited, "Downloaded \(url.lastPathComponent)")
            case .failure(.passkeyCheck(.dismissed)):
                downloads[item] = nil
            case let .failure(error):
                downloads[item] = .failed(error.message)
                log(.failed, error.message)
            }
        }
    }

    /// Stops a download and removes the part that arrived.
    func cancelDownload(_ item: DownloadItem) {
        downloadTasks.removeValue(forKey: item)?.cancel()
        downloads[item] = nil
    }

    /// Stops each download of the account that leaves. The complete files follow the rules of ``ExportFiles``.
    private func cancelDownloads() {
        downloadTasks.values.forEach { $0.cancel() }
        downloadTasks = [:]
        downloads = [:]
    }

    /// The time between two progress values.
    private static let progressInterval: Duration = .milliseconds(200)

    /// Downloads one file with `request`, which fills the file and gives its name. Returns `nil` after a cancel, and then
    /// leaves no file.
    private static func download(
        exports: ExportFiles, request: @escaping @MainActor (URL) async throws(PhoneAPIError) -> String,
        onProgress: @escaping @MainActor () -> Void
    ) async -> Result<URL, PhoneAPIError>? {
        guard let part = try? exports.reserve() else { return .failure(.rejected("File not written")) }
        // The end of this function and a cancel both stop the progress, so it also ends when no request starts.
        async let _: Void = showProgress(onProgress)
        let result = await attempt { () async throws(PhoneAPIError) in try await request(part) }
        guard !Task.isCancelled else {
            exports.discard(part)
            return nil
        }
        switch result {
        case let .success(name):
            if let url = try? exports.complete(part, name: name) { return .success(url) }
            exports.discard(part)
            return .failure(.rejected("File not written"))
        case let .failure(error):
            exports.discard(part)
            return .failure(error)
        }
    }

    /// Calls `onProgress` until the task ends.
    private static func showProgress(_ onProgress: @MainActor () -> Void) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: progressInterval)
            if !Task.isCancelled { onProgress() }
        }
    }

    /// Schedules the deletion of the account in 14 days. A second tap on a running request does nothing.
    @discardableResult
    func scheduleDeletion(on page: UUID? = nil) async -> Bool {
        guard !isSchedulingDeletion else { return false }
        let epoch = sessionEpoch
        isSchedulingDeletion = true
        defer { if epoch == sessionEpoch { isSchedulingDeletion = false } }
        if let api {
            let status: AccountDeletionStatus
            do {
                status = try await confirmed(on: page, api) { () async throws(PhoneAPIError) in try await Self.requestDeletion(api) }
            } catch {
                return fail(error, epoch: epoch)
            }
            guard epoch == sessionEpoch else { return false }
            deletion = status
        } else {
            let date = now().addingTimeInterval(Double(AccountDeletionStatus.graceDays) * 86400)
            deletion = AccountDeletionStatus(scheduledFor: AccountDeletionStatus.format(date), counts: localCounts)
        }
        // The server revokes every other session and every watch credential when it schedules the deletion.
        accountSessions.removeAll { !$0.current }
        forgetWatch(declinesPairing: true)
        bridges?.withdrawWatchHandoff()
        log(.edited, "Account deletion scheduled")
        return true
    }

    static let deletionNotConfirmed = "No answer from the server. Refresh to see if the deletion is scheduled."

    /// Sends the schedule of the deletion. Without an answer, the state on the server tells if the deletion is scheduled.
    private static func requestDeletion(_ api: PhoneAPI) async throws(PhoneAPIError) -> AccountDeletionStatus {
        do {
            return try await api.scheduleDeletion()
        } catch {
            guard error.isUncertain else { throw error }
            guard let status = try? await api.deletionStatus() else { throw .unavailable(deletionNotConfirmed) }
            guard status.scheduledFor != nil else { throw error }
            return status
        }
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

    /// Removes the paired watch from this iPhone after its session on the server ended.
    ///
    /// `declinesPairing` is `true` after the runner ended the pairing. Without it, the unpaired watch asks for a
    /// credential and the phone pairs it again at once, which is right only after an expiry. The runner can also end
    /// a pairing that this iPhone does not know as its own.
    private func forgetWatch(declinesPairing: Bool) {
        if declinesPairing { setAutoPairDeclined(true) }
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

    /// Claims the code that the watch shows. Returns an error text, or `nil` after a pairing.
    func claimWatch(code: String) async -> String? {
        let code = WatchCode.typed(code)
        guard WatchCode.isComplete(code) else { return "Enter the \(WatchCode.length) characters" }
        let epoch = sessionEpoch
        if let api {
            let claimed: ClaimedWatch
            do {
                claimed = try await api.claimWatch(code: code)
            } catch {
                return error.message
            }
            guard epoch == sessionEpoch else { return "The account changed during the pairing" }
            watch = claimed.link
            setAutoPairDeclined(false)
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

    // MARK: Watch link

    private var nowMs: Int64 { Int64(now().timeIntervalSince1970 * 1000) }

    /// `true` when the phone can pair its own watch now: live, with a known account and an active link.
    var canPairWatchFromPhone: Bool {
        WatchPairingPlan.canHandOff(watchPairingFacts)
    }

    /// The session that a new pairing of the watch of this iPhone replaces, or `nil` without one.
    ///
    /// The watch does not tell its session. With a second watch on the account, the old session stays until its end,
    /// so the phone never revokes the session of the other watch.
    var replaceableWatchId: String? {
        accountSessions.count(where: { $0.scope == .watch }) > 1 ? nil : watch?.deviceId
    }

    /// The facts of the phone for `WatchPairingPlan`.
    var watchPairingFacts: WatchPairingFacts {
        WatchPairingFacts(
            isLive: mode == .live, phoneUserId: session?.userId, isActivated: watchLink.link.isActivated,
            hasCounterpart: watchLink.link.hasCounterpart, status: watchLink.status,
            pairedWatchExpiresAtMs: watch?.expiresAt, autoPairDeclined: watchLink.autoPairDeclined,
            hasPendingHandoff: watchLink.pendingHandoff != nil, nowMs: nowMs
        )
    }

    func setWatchLinkState(_ state: WatchLinkState) {
        guard watchLink.link != state else { return }
        watchLink.link = state
    }

    /// Stores the last status of the watch. Its receipt counts only for a watch of this account.
    func setWatchStatus(_ status: WatchLinkStatus) {
        watchLink.status = status
        let before = watchState
        watchState.report(status, accountId: session?.userId)
        if watchState != before { sharedStateDidChange() }
    }

    /// `true` when the watch reported this revision of the run. The demo has no watch link, so its paired watch holds each run.
    func isOnWatch(_ run: ScheduledRun) -> Bool {
        mode == .demo ? watch != nil : watchState.holds(run)
    }

    /// `true` when the watch reported the route file of the run.
    func isRouteOnWatch(_ run: ScheduledRun) -> Bool {
        mode == .demo ? watch != nil : watchState.holdsRoute(of: run, hashes: watchPlan.runSet?.routeHashes ?? [:])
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

    /// Notes that the phone must still revoke the watch session `id`, or that the session is gone.
    func setWaitsForRevoke(_ id: String, _ waits: Bool) {
        if waits { watchLink.unrevokedIds.insert(id) } else { watchLink.unrevokedIds.remove(id) }
        persistHandoff()
    }

    /// Revokes each watch session that waits for it. The sessions without a good answer wait for the next call.
    func sendRevokes() async {
        guard let api, let token = session?.token else { return }
        let gone = await Self.revoke(watchLink.unrevokedIds, through: api, within: .seconds(10))
        guard session?.token == token else { return }
        for id in gone { setWaitsForRevoke(id, false) }
    }

    func setAutoPairDeclined(_ declined: Bool) {
        guard declined || watchLink.autoPairDeclined else { return }
        watchLink.autoPairDeclinedAtMs = declined ? nowMs : nil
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
        persist(watchLink.record, WatchHandoffRecord.cacheKey)
    }

    /// The stored watch record of the account with the cache `scope`, or `nil` without one.
    private func watchRecord(scope: String) -> WatchHandoffRecord? {
        guard var record = caches.cache(scope: scope).load(WatchHandoffRecord.self, key: WatchHandoffRecord.cacheKey)?.value else { return nil }
        // An older build stored no time of the decline.
        if record.autoPairDeclined, record.autoPairDeclinedAtMs == nil { record.autoPairDeclinedAtMs = nowMs }
        return record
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

    /// `true` while the server stores a new route.
    private(set) var isSavingRoute = false

    /// Saves the route in the other direction, or out and back, as a new route with a free name.
    ///
    /// A second call during the request gives `nil` and makes no copy.
    @discardableResult
    func saveVariant(of route: RouteRecord, outAndBack: Bool) async -> RouteRecord? {
        guard !isSavingRoute else { return nil }
        isSavingRoute = true
        defer { isSavingRoute = false }
        let points = outAndBack ? RoutePolyline.outAndBack(route.points) : RoutePolyline.reversed(route.points)
        guard points.count > 1 else { return nil }
        // After a lost answer, a refresh can bring the route of that attempt. The next attempt keeps its name and its identifier.
        let taken = routes.filter { !newItemIds.isOpen($0.id) }.map(\.name)
        let climbM = route.elevationGainM.map { outAndBack ? $0 * 2 : $0 }
        let request = PhoneAPI.NewRoute(
            name: RouteNames.free("\(route.name) \(outAndBack ? "out and back" : "reversed")", taken: taken),
            distanceM: outAndBack ? route.distanceM * 2 : route.distanceM,
            elevationGainM: climbM,
            shape: outAndBack ? .outAndBack : route.shape,
            surfaceBreakdown: route.surfaceBreakdown,
            waytypeBreakdown: route.waytypeBreakdown,
            polyline: RoutePolyline.encode(points)
        )
        let epoch = sessionEpoch
        let saved: RouteRecord
        if let api {
            do { saved = try await api.createRoute(request, id: newItemIds.id(for: request)) } catch {
                if case .conflict = error, epoch == sessionEpoch { newItemIds.finish(request) }
                fail(error, epoch: epoch)
                return nil
            }
            guard epoch == sessionEpoch else { return nil }
            newItemIds.finish(request)
        } else {
            saved = RouteRecord(
                id: "demo-route-\(routes.count + 1)", name: request.name, distanceM: request.distanceM,
                elevationGainM: climbM, shape: request.shape, surfaceBreakdown: request.surfaceBreakdown,
                waytypeBreakdown: request.waytypeBreakdown, polyline: request.polyline, changeSeq: 0
            )
        }
        // A refresh after a lost answer can have the route.
        routes.removeAll { $0.id == saved.id }
        routes.append(saved)
        serverRead([saved.id], .routes)
        recordWrite(.routes)
        persist(routes, "routes")
        return saved
    }

    /// Deletes a route. The server also takes it from each scheduled run, so the phone reads the plan again.
    @discardableResult
    func deleteRoute(id: String) async -> Bool {
        let epoch = sessionEpoch
        if let api {
            do { try await api.deleteRoute(id: id) } catch { return fail(error, epoch: epoch) }
            guard epoch == sessionEpoch else { return false }
        }
        routes.removeAll { $0.id == id }
        newItemIds.forget([id])
        serverRead([id], .routes)
        recordWrite(.routes)
        persist(routes, "routes")
        await deletePack(routeId: id)
        guard epoch == sessionEpoch else { return false }
        if api != nil {
            await reloadSchedule(needsNewRuns: true)
            await reloadPreparedRuns()
        } else {
            schedule?.releaseRoute(id)
            sharedStateDidChange()
        }
        return true
    }

    // MARK: Names and stretches

    /// Gives the item that the runner saw as `seen` another name.
    ///
    /// The change number of an item also goes up without a new name, for example after the delete of its route. After a
    /// conflict the phone reads the item again, and it sends the name again while the item has the name that the runner saw.
    func rename(_ seen: NamedItem, to name: String) async -> NameSave {
        let epoch = sessionEpoch
        do throws(PhoneAPIError) {
            guard let api else {
                store(seen.renamed(name))
                return .saved
            }
            var base = seen.changeSeq
            for _ in 0..<Self.runSaveAttempts {
                do {
                    let stored = try await api.rename(seen, to: name, baseChangeSeq: base)
                    guard epoch == sessionEpoch else { return .notSaved }
                    store(stored)
                    if case .route = stored { await reloadPreparedRuns() }
                    return .saved
                } catch .conflict {
                    guard epoch == sessionEpoch else { return .notSaved }
                }
                guard let newer = try await readAgain(seen, api: api) else { throw .notFound }
                guard epoch == sessionEpoch else { return .notSaved }
                guard newer.name == seen.name else {
                    store(newer)
                    return .changedElsewhere(newer)
                }
                base = newer.changeSeq
            }
            throw .conflict
        } catch {
            fail(error, epoch: epoch)
            return .notSaved
        }
    }

    /// The stretches that are not in the archive.
    var activeStretches: [StretchRecord] { stretches.filter { $0.archivedAt == nil } }

    /// Deletes the stretch that the runner saw as `seen`. A stretch that another device renamed, archived or took back
    /// stays, and the conflict shows. The runner then confirms the delete of the newer stretch.
    @discardableResult
    func deleteStretch(_ seen: StretchRecord) async -> Bool {
        let epoch = sessionEpoch
        if let api {
            do throws(PhoneAPIError) {
                try await deleteStretch(seen, api: api, epoch: epoch)
            } catch .notFound {
                // Another device deleted it.
            } catch {
                return fail(error, epoch: epoch)
            }
            guard epoch == sessionEpoch else { return false }
        }
        stretches.removeAll { $0.id == seen.id }
        serverRead([seen.id], .stretches)
        recordWrite(.stretches)
        persist(stretches, "stretches")
        return true
    }

    private func deleteStretch(_ seen: StretchRecord, api: PhoneAPI, epoch: Int) async throws(PhoneAPIError) {
        var base = seen.changeSeq
        for _ in 0..<Self.runSaveAttempts {
            do { return try await api.deleteStretch(id: seen.id, baseChangeSeq: base) } catch .conflict {}
            guard epoch == sessionEpoch else { return }
            guard case let .stretch(newer) = try await readAgain(.stretch(seen), api: api) else { throw .notFound }
            guard epoch == sessionEpoch else { return }
            guard newer.name == seen.name, newer.archivedAt == seen.archivedAt else {
                store(.stretch(newer))
                break
            }
            base = newer.changeSeq
        }
        throw .conflict
    }

    /// The item on the server, or `nil` when it is gone. The server has no request for one route or one stretch.
    private func readAgain(_ item: NamedItem, api: PhoneAPI) async throws(PhoneAPIError) -> NamedItem? {
        switch item {
        case .route: try await api.routes().items.first { $0.id == item.id }.map(NamedItem.route)
        case .stretch: try await api.stretches().items.first { $0.id == item.id }.map(NamedItem.stretch)
        }
    }

    /// Puts an item of the server in its list, in the place of the older one.
    private func store(_ item: NamedItem) {
        switch item {
        case let .route(route):
            guard let index = routes.firstIndex(where: { $0.id == route.id }) else { return }
            routes[index] = route
            serverRead([route.id], .routes)
            recordWrite(.routes)
            persist(routes, "routes")
        case let .stretch(stretch):
            guard let index = stretches.firstIndex(where: { $0.id == stretch.id }) else { return }
            stretches[index] = stretch
            serverRead([stretch.id], .stretches)
            recordWrite(.stretches)
            persist(stretches, "stretches")
        }
    }

    /// `true` while the server searches the runs for attempts of a stretch.
    var searchesAttempts: Bool { stretches.contains { $0.matching == .pending } }

    /// Reads the stretches again and again until the search for attempts ends. The view that shows the stretches stops it.
    func followAttemptSearch(every interval: Duration = .seconds(5)) async {
        while searchesAttempts, !signInRequired {
            do { try await Task.sleep(for: interval) } catch { return }
            guard mapNetwork.isConnected else { continue }
            await reloadStretches()
        }
    }

    private func reloadStretches() async {
        guard let api else { return }
        let epoch = sessionEpoch
        var intake = Intake(number: versions.beginRequest())
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.stretches() }
        guard epoch == sessionEpoch else { return }
        applyList(result, .stretches, earlier: stretches, &intake) { stretches = $0; persist(stretches, "stretches") }
        if intake.failures.contains(.unauthorized) { signInRequired = true }
    }

    // MARK: Plan

    /// `true` while the server stores a new plan. An edit in that time would start from runs that the plan replaces.
    private var isStoringPlan: Bool { if case .applying = planBuild?.phase { true } else { false } }

    /// `true` when the phone can change scheduled runs: in the demo, or with a connection after a good read.
    var canEditPlan: Bool {
        !isStoringPlan && PlanEditRules.canEdit(isDemo: mode == .demo, isLoaded: scheduleState == .current, isConnected: mapNetwork.isConnected)
    }

    /// `true` when the phone can ask the server for a change of the plan: in the demo, or with a connection.
    var canReachPlan: Bool { mode == .demo || mapNetwork.isConnected }

    /// The line at the top of the plan screens. A conflict shows first, and the failed writes stay behind it.
    var planBanner: PlanBanner? {
        if conflictTimer != nil { return .conflict }
        return planWrites.failed.isEmpty ? nil : .notSaved
    }

    /// The first day of the shown week.
    var shownMonday: String { PlanWeek.dates(weekContaining: shownPlanDay ?? today).first ?? today }

    /// `true` when ``schedule`` has every day of the shown week. The demo has a fixed set of weeks.
    var hasShownWeek: Bool { mode == .demo || schedule?.covers(weekContaining: shownMonday) == true }

    /// `true` while the week that is `weeks` weeks from the shown week is in the range of the server.
    func canShowWeek(movedBy weeks: Int) -> Bool {
        guard let target = IsoDay.adding(weeks * 7, to: shownMonday).flatMap(IsoDay.epochDay), let now = IsoDay.epochDay(today) else { return false }
        return abs(target - WeekLabel.weekStart(epochDay: now)) <= ScheduledWindow.weeksFromToday * 7
    }

    /// Shows the week that is `weeks` weeks from the shown week, and reads it when the phone does not have it.
    func showWeek(movedBy weeks: Int) {
        guard canShowWeek(movedBy: weeks) else { return }
        shownPlanDay = IsoDay.adding(weeks * 7, to: shownMonday)
        Task { await reloadSchedule() }
    }

    func showCurrentWeek() {
        shownPlanDay = nil
        if !hasShownWeek { Task { await reloadSchedule() } }
    }

    /// The days that the phone asks from the server.
    private var scheduleRange: (from: String, to: String) {
        ScheduledWindow.range(shown: shownMonday, today: today) ?? (today, today)
    }

    /// Reads the scheduled runs around the shown week again.
    ///
    /// A write during a read makes the answer old. The phone then reads again when it does not have the shown week, or
    /// when `needsNewRuns` tells that its runs are old.
    func reloadSchedule(needsNewRuns: Bool = false) async {
        guard let api else { return }
        let epoch = sessionEpoch
        var reads = 0
        var overtaken = false
        repeat {
            let range = scheduleRange
            if scheduleState == .failed { scheduleState = .unread }
            var intake = Intake(number: versions.beginRequest())
            let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.scheduledRuns(from: range.from, to: range.to) }
            guard epoch == sessionEpoch else { return }
            applySchedule(result, range, &intake)
            if intake.failures.contains(.unauthorized) { signInRequired = true }
            sharedStateDidChange()
            reads += 1
            overtaken = versions.version(of: .scheduledRuns) > intake.number
        } while PlanEditRules.readsAgain(afterReads: reads, overtaken: overtaken, hasShownWeek: hasShownWeek, needsNewRuns: needsNewRuns)
    }

    /// Reads the saved workouts and the templates again.
    func reloadWorkoutLibrary() async {
        guard let api else { return }
        workoutLibraryFailed = false
        let epoch = sessionEpoch
        var intake = Intake(number: versions.beginRequest())
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.workoutLibrary() }
        guard epoch == sessionEpoch else { return }
        applyLibrary(result, &intake)
    }

    /// `true` while a write of the run waits for the server.
    func isWriting(_ run: ScheduledRun) -> Bool { planWrites.runIds.contains(run.id) }

    /// `true` while a write that changes the day waits for the server.
    func isWriting(on date: String) -> Bool { planWrites.isWriting(on: date) }

    /// `true` when the runner can change the run now. A done run stays as it is, and a run that another device removed is gone.
    func canEdit(_ run: ScheduledRun) -> Bool {
        canEditPlan && run.status != .done && !isWriting(run) && scheduledRun(id: run.id) != nil
    }

    /// Puts the workout of `pick` on its day, or in the place of `replaced` with its day and its route.
    /// The sheet of the pick closes after the server stored the write.
    ///
    /// `opened` is the replaced run that the runner saw. When another device gave it another workout since then, the
    /// phone shows the conflict and sends nothing.
    @discardableResult
    func plan(_ pick: PlanPick, replacing replaced: ScheduledRun? = nil, openedAs opened: ScheduledRun? = nil) async -> Bool {
        guard let replaced else { return await add(pick, toOpenDay: false) }
        if let opened, opened.source != replaced.source, pick.source != replaced.source {
            showConflict()
            return false
        }
        return await write(replaced.write { $0.take(pick.source) }.map { [$0] } ?? [], then: .closeSheet(pick.sheet))
    }

    /// Puts a suggested workout on its day. The phone refuses a workout for another day than today, and a day that has its run.
    @discardableResult
    func addSuggestion(_ candidate: WorkoutCandidate, for date: String) async -> Bool {
        guard date == today, isTodayOpen, !isWriting(on: date) else { return false }
        return await add(PlanPick(sheet: UUID(), date: date, source: candidate.source), toOpenDay: true)
    }

    /// Adds a run. After an Add for the same day that has no answer, the new pick takes the place of that run.
    ///
    /// The server can have the first run, so the phone reads the schedule before the second pick.
    private func add(_ pick: PlanPick, toOpenDay: Bool) async -> Bool {
        let unconfirmed = planWrites.unconfirmedRun(on: pick.date)
        if unconfirmed != nil, api != nil {
            let epoch = sessionEpoch
            await reloadSchedule(needsNewRuns: true)
            guard epoch == sessionEpoch, canEditPlan else { return false }
        }
        let id = unconfirmed ?? pick.runId
        if toOpenDay, schedule?.runs.contains(where: { $0.date == pick.date && $0.status != .skipped && $0.id != id }) == true { return false }
        let present = scheduledRun(id: id).flatMap { $0.date == pick.date ? $0 : nil }
        let operation = if let present {
            present.write { $0.take(pick.source) }
        } else {
            ScheduledRunOperation.put(id: id, ScheduledRunWrite(date: pick.date, source: pick.source))
        }
        return await write(operation.map { [$0] } ?? [], then: .closeSheet(pick.sheet), onlyOn: toOpenDay ? pick.date : nil)
    }

    /// Moves a run to `date` and then closes `sheet`. A planned run on that day takes the old day.
    @discardableResult
    func move(_ run: ScheduledRun, to date: String, closing sheet: UUID) async -> Bool {
        await write(PlanWeek.move(run, to: date, in: schedule?.runs ?? []), then: .closeSheet(sheet))
    }

    @discardableResult
    func setSkipped(_ skipped: Bool, _ run: ScheduledRun) async -> Bool {
        await write(run.write { $0.isSkipped = skipped }.map { [$0] } ?? [])
    }

    /// Gives a locked run back to the plan, so the next generation can change it.
    @discardableResult
    func unlock(_ run: ScheduledRun) async -> Bool {
        await write(run.write { $0.locked = false }.map { [$0] } ?? [])
    }

    @discardableResult
    func removeScheduled(_ run: ScheduledRun) async -> Bool {
        await write([run.removal])
    }

    /// Stores the day and the route of a run in one step and then closes `sheet`. `nil` removes the route.
    ///
    /// `opened` is the run that the runner saw before the choice. When another device changed a chosen value since
    /// then, the phone shows the conflict and sends nothing.
    @discardableResult
    func change(_ run: ScheduledRun, openedAs opened: ScheduledRun, date: String, routeId: String?, closing sheet: UUID) async -> Bool {
        guard date == run.date || run.date == opened.date, routeId == run.routeId || run.routeId == opened.routeId else {
            showConflict()
            return false
        }
        var routed = run
        routed.routeId = routeId
        let operations = date == run.date
            ? routed.write { _ in }.map { [$0] } ?? []
            : PlanWeek.move(routed, to: date, in: schedule?.runs ?? [])
        return await write(operations, then: .closeSheet(sheet))
    }

    /// Links the recorded run of a day to the workout of the day, so the workout is done.
    @discardableResult
    func linkRun(in day: PlanDay) async -> Bool {
        await write(PlanWeek.link(in: day).map { [$0] } ?? [], then: .refresh)
    }

    /// Sends the failed writes again. A repeat of a write that the server stored changes nothing.
    ///
    /// Without a connection, the writes and the banner stay.
    func retryPlanWrites() {
        guard canReachPlan else { return }
        Task {
            dropPastSuggestions()
            if scheduleState != .current { await reloadSchedule() }
            for write in planWrites.failed where planWrites.failed.contains(write) { await send(write) }
        }
    }

    /// Drops each failed Add of a suggestion whose day is over. Returns `true` when it dropped one.
    ///
    /// The server can have the run, so no edit starts before the phone read the schedule again.
    @discardableResult
    private func dropPastSuggestions() -> Bool {
        guard planWrites.dropFailed(before: today) else { return false }
        if api != nil { scheduleState = .unread }
        return true
    }

    /// Drops the failed writes. The server can have one of them, so no edit starts before the phone read the schedule again.
    func dismissPlanBanner() {
        planWrites.dismissFailed()
        guard api != nil else { return }
        scheduleState = .unread
        Task { await reloadSchedule(needsNewRuns: true) }
    }

    /// Shows the conflict banner for the closed sheet of a run that another device removed.
    func explainLostRun(_ id: String) {
        if lostRunIds.contains(id) { showConflict() }
    }

    /// Sends writes of scheduled runs. The phone changes its copy only after the server accepts them.
    ///
    /// A second write of a run waits: the screens disable its controls, and this function refuses it.
    @discardableResult
    private func write(
        _ operations: [ScheduledRunOperation], then followUp: PlanWrite.FollowUp = .none, onlyOn day: String? = nil
    ) async -> Bool {
        await send(PlanWrite(operations, then: followUp, onlyOn: day))
    }

    /// Sends one unit of writes and runs its follow-up after the server stored it, also in a retry.
    @discardableResult
    private func send(_ write: PlanWrite) async -> Bool {
        guard canEditPlan else { return false }
        guard let api else {
            guard writeDemo(write.operations) else { return false }
            await complete(write.followUp)
            return true
        }
        guard planWrites.start(write) else { return false }
        let epoch = sessionEpoch
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.write(write.operations) }
        guard epoch == sessionEpoch else { return false }
        switch result {
        case let .success(change):
            let sawRead = finish(write)
            recordWrite(.scheduledRuns)
            serverRead(change.runs.map(\.id) + change.deletedIds, .scheduledRuns)
            schedule?.merge(change.runs, deletedIds: Set(change.deletedIds), sawRead: sawRead)
            persist(schedule, "scheduled-runs")
            sharedStateDidChange()
            if sawRead { await reloadSchedule(needsNewRuns: true) }
            guard epoch == sessionEpoch else { return false }
            Task { await reloadPreparedRuns() }
            await complete(write.followUp)
            return true
        case .failure(.conflict):
            editConflicts += 1
            finish(write)
            log(.failed, PhoneAPIError.conflict.message)
            await reloadSchedule(needsNewRuns: true)
            guard epoch == sessionEpoch else { return false }
            showConflict()
        case let .failure(error):
            finish(write, keepsForRetry: true)
            if error == .unauthorized { signInRequired = true }
            log(.failed, error.message)
        }
        return false
    }

    /// Ends a write in the queue. Returns `true` when the phone took a read of the schedule during the write.
    @discardableResult
    private func finish(_ write: PlanWrite, keepsForRetry: Bool = false) -> Bool {
        let sawRead = planWrites.finish(write, keepsForRetry: keepsForRetry)
        if !planWrites.isSending { resumeWriteWaiters() }
        return sawRead
    }

    private func resumeWriteWaiters() {
        let waiters = writeWaiters
        writeWaiters = []
        waiters.forEach { $0.resume() }
    }

    private func complete(_ followUp: PlanWrite.FollowUp) async {
        switch followUp {
        case .none: break
        case .refresh: await refresh()
        case let .closeSheet(sheet): finishedPlanSheet = sheet
        }
    }

    /// Shows the conflict banner for 4 seconds.
    private func showConflict() {
        conflictTimer?.cancel()
        conflictTimer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            self?.conflictTimer = nil
        }
    }

    /// Applies writes to the demo runs in memory.
    private func writeDemo(_ operations: [ScheduledRunOperation]) -> Bool {
        guard !operations.isEmpty else { return false }
        for operation in operations {
            switch operation {
            case let .delete(id, _):
                schedule?.merge([], deletedIds: [id])
            case let .put(id, write):
                let present = schedule?.runs.first { $0.id == id }
                let template = workoutLibrary?.templates.first { write.source == .template(templateId: $0.id, values: $0.defaults) }
                guard let title = template?.defaultWorkout ?? present?.workout else { return false }
                schedule?.merge([ScheduledRun(
                    id: id, date: write.date, source: write.source, workout: title, routeId: write.routeId,
                    status: write.linkedRunId != nil ? .done : write.isSkipped ? .skipped : .planned, runId: write.linkedRunId, revision: (present?.revision ?? 0) + 1,
                    steps: template?.defaultSteps ?? present?.steps ?? [], totals: template?.defaultTotals ?? present?.totals ?? PlannedTotals(),
                    origin: present?.origin ?? .user, locked: present?.isLocked(after: write) ?? false
                )])
            }
        }
        sharedStateDidChange()
        return true
    }

    /// Fetches the documents of the watch after a change of the plan. After a failure, a later read of the plan tries again.
    private func reloadPreparedRuns() async {
        guard let api else { return }
        let epoch = sessionEpoch
        var intake = Intake(number: versions.beginRequest())
        async let nextResult = Self.attempt { () async throws(PhoneAPIError) in try await api.nextRuns() }
        async let setResult = Self.attempt { () async throws(PhoneAPIError) in try await api.preparedRunSet() }
        let results = (next: await nextResult, set: await setResult)
        guard epoch == sessionEpoch else { return }
        applyPrepared(next: results.next, set: results.set, &intake)
        if !intake.failures.isEmpty { planNeedsRead = true }
        sharedStateDidChange()
        bridges?.accountDocumentsChanged()
    }

    /// Reacts to a change of the network path: the Wi-Fi rule of the packs, and a new read after the connection returns.
    private func networkChanged() {
        enforceWiFiRule()
        readWhatIsOld()
    }

    /// The shortest time between two refreshes that the return of the app to the foreground starts.
    private static let foregroundRefreshInterval: TimeInterval = 30

    /// Reacts to the return of the app to the foreground: the day can be another one, and the server can have new data.
    ///
    /// The data on the screens stays until the answers arrive. A failed read gets another try at once.
    func becameActive() {
        dayMayHaveChanged()
        guard mode == .live, mapNetwork.isConnected, !isSyncing else { return }
        if let refreshedAt, now().timeIntervalSince(refreshedAt) < Self.foregroundRefreshInterval { return readWhatIsOld() }
        // A second call before the start of the refresh finds this time.
        refreshedAt = now()
        Task { await refresh() }
    }

    /// Reacts to a new day or to another time zone.
    func dayMayHaveChanged() {
        dayMark += 1
        if dropPastSuggestions() { Task { await reloadSchedule(needsNewRuns: true) } }
        sharedStateDidChange()
    }

    /// Reads the account again when the last read left a document of the plan or the prediction behind.
    private func readWhatIsOld() {
        guard mode == .live, mapNetwork.isConnected, !isSyncing, scheduleState == .failed || planNeedsRead || predictionFailed else { return }
        Task { await refresh() }
    }

    private var hasUnsentPlanEdits: Bool {
        cache.load(Bool.self, key: PlanEditsMigration.markerKey) == nil
            && cache.load(PlanEditsMigration.StoredEdits.self, key: PlanEditsMigration.editsKey) != nil
    }

    /// Moves the plan edits of an earlier build to the server, one time for each account.
    ///
    /// The migration needs the routes of the server. Without them it waits for the next refresh.
    private func migratePlanEdits(_ api: PhoneAPI, epoch: Int) async {
        guard cache.load(Bool.self, key: PlanEditsMigration.markerKey) == nil,
              let edits = cache.load(PlanEditsMigration.StoredEdits.self, key: PlanEditsMigration.editsKey)?.value
        else { return }
        guard let serverRoutes = try? await api.routes(), epoch == sessionEpoch else { return }
        let plan = PlanEditsMigration.plan(edits, today: today, routeIds: Set(serverRoutes.items.map(\.id)).union(serverRoutes.unreadableIds))
        let outcome = await PlanEditsMigration.run(plan) { operations in
            guard epoch == sessionEpoch else { return .unavailable }
            do throws(PhoneAPIError) {
                let change = try await api.write(operations)
                if epoch == sessionEpoch { serverRead(change.runs.map(\.id) + change.deletedIds, .scheduledRuns) }
                return .saved
            } catch {
                switch error {
                case .conflict: return .conflict
                case .notFound, .rejected, .refused: return .refused(error.message)
                case .unauthorized, .rateLimited, .unavailable, .cancelled, .passkeyCheck: return .unavailable
                }
            }
        }
        guard epoch == sessionEpoch, case let .finished(keepsEdits, messages) = outcome else { return }
        messages.forEach { log(.failed, $0) }
        persist(true, PlanEditsMigration.markerKey)
        if !keepsEdits { removeCached(PlanEditsMigration.editsKey) }
    }

    /// Stores the time zone of this iPhone on the server when it differs from the stored one.
    private func sendTimeZone(_ api: PhoneAPI, epoch: Int) async {
        let zone = TimeZone.current.identifier
        guard settings.timeZone != zone, refusedTimeZone != zone else { return }
        do {
            let saved = try await api.updateTimeZone(zone)
            guard epoch == sessionEpoch else { return }
            settings = saved
            recordWrite(.settings)
            persist(settings, "settings")
        } catch {
            if case .rejected = error, epoch == sessionEpoch { refusedTimeZone = zone }
        }
    }

    private func applySchedule(
        _ result: Result<ListAnswer<ScheduledRun>, PhoneAPIError>, _ range: (from: String, to: String), _ intake: inout Intake
    ) {
        if Self.hasFailed(result), intake.number > versions.version(of: .scheduledRuns) { scheduleState = .failed }
        apply(result, .scheduledRuns, &intake) { answer in
            setUnreadable(answer.unreadableIds, .scheduledRuns)
            let window = ScheduledWindow(from: range.from, to: range.to, answer: answer, after: schedule)
            lostRunIds.formUnion(window.runsLost(since: schedule).subtracting(planWrites.runIds))
            planWrites.recordRead()
            schedule = window
            scheduleState = .current
            persist(schedule, "scheduled-runs")
        }
    }

    private func applyLibrary(
        _ result: Result<(saved: ListAnswer<SavedWorkout>, templates: [WorkoutTemplate]), PhoneAPIError>, _ intake: inout Intake
    ) {
        if Self.hasFailed(result) { workoutLibraryFailed = true }
        let templates = (try? result.get())?.templates ?? []
        applyList(result.map(\.saved), .workouts, earlier: workoutLibrary?.saved ?? [], &intake) {
            workoutLibrary = WorkoutLibrary(saved: $0, templates: templates)
            workoutLibraryFailed = false
            persist(workoutLibrary, "workouts")
        }
    }

    /// Stores the documents of the watch. Each one keeps the time of its own last good read.
    private func applyPrepared(next: Result<Data?, PhoneAPIError>, set: Result<Data, PhoneAPIError>, _ intake: inout Intake) {
        let readAtMs = Int64(now().timeIntervalSince1970 * 1000)
        let before = watchPlan
        // The last answer names only the runs of its days. The other unreadable runs are in the window.
        let kept = schedule?.unreadable ?? []
        let unreadable = UnreadablePlanItems(
            runIds: (unreadableIds[.scheduledRuns] ?? []).union(kept.map(\.id)), routeIds: unreadableIds[.routes] ?? [],
            scheduled: (schedule?.runs ?? []) + kept
        )
        apply(next, .nextRuns, &intake) { if let json = $0 { watchPlan.readNextRuns(json, atMs: readAtMs, unreadable: unreadable) } }
        apply(set, .preparedRunSet, &intake) {
            if let document = PreparedRunSetDocument($0) { watchPlan.readRunSet(document, atMs: readAtMs, unreadable: unreadable) }
        }
        if watchPlan != before { persist(watchPlan, "watch-plan") }
    }

    /// `true` when the phone can send the plan with `PUT /plan`: in the demo, or with a connection after a good `GET /plan`.
    var canSavePlan: Bool {
        !isStoringPlan && PlanEditRules.canEdit(isDemo: mode == .demo, isLoaded: planLoadState == .loaded, isConnected: mapNetwork.isConnected)
    }

    /// Why the phone cannot send the plan now, or `nil` when it can.
    private var planSaveRefusal: String? {
        if canSavePlan { return nil }
        return planLoadState == .loaded ? "Offline" : "The plan is not loaded. Load the plan again before you change it."
    }

    /// Fetches the plan with `GET /plan` again, for example after a failed refresh.
    func reloadPlan() async {
        guard api != nil else {
            planLoadState = .loaded
            return
        }
        let epoch = sessionEpoch
        if let failure = await readPlan() { fail(failure, epoch: epoch) }
    }

    /// Reads the plan and returns the failure of the request. A session change gives `nil`.
    private func readPlan() async -> PhoneAPIError? {
        guard let api else { return nil }
        let epoch = sessionEpoch
        var intake = Intake(number: versions.beginRequest())
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.plan() }
        guard epoch == sessionEpoch else { return nil }
        applyPlan(result, &intake)
        return intake.failures.first
    }

    /// Applies an adaptation to the block weeks and stores the plan with `PUT /plan`.
    ///
    /// The phone gives the adaptation its identifier. A second attempt has the same one, so a lost answer never applies
    /// the adaptation two times.
    @discardableResult
    func applyAdaptation(_ draft: PlanAdaptation) async -> Bool {
        var adaptation = draft
        adaptation.id = newItemIds.id(for: draft)
        if trainingPlan?.adaptations.contains(where: { $0.id == adaptation.id }) == true {
            newItemIds.finish(draft)
            return true
        }
        var update = TrainingPlanUpdate(changing: trainingPlan)
        update.blockWeeks = PlanAdaptationModel.apply(adaptation, to: update.blockWeeks)
        update.adaptations.append(adaptation)
        let epoch = sessionEpoch
        let outcome = await save(update, note: "\(adaptation.kind.title) added to the plan")
        guard epoch == sessionEpoch else { return false }
        switch outcome {
        case .saved:
            newItemIds.finish(draft)
            return true
        case .changedElsewhere: errorMessage = PhoneAPIError.conflict.message
        case let .notSaved(reason): errorMessage = reason
        }
        return false
    }

    /// Stores the goal race with `PUT /plan`, or deletes it for `nil`. The weeks and the adaptations stay as they are.
    ///
    /// The phone refuses a race before today. `opened` is the plan that the runner saw, or `nil` without a plan. When another
    /// device changed the goal since then, the phone takes the plan of the server, and a second save starts from that plan.
    /// After a change of only the weeks or the adaptations, the phone sends the goal again with the newer ones.
    func saveGoal(_ race: GoalRace?, from opened: TrainingPlan?) async -> PlanSave {
        if let race, race.date < today { return .notSaved(PlanRefusal.raceInPast.title) }
        let send = { (base: TrainingPlan?) in
            var update = TrainingPlanUpdate(changing: base)
            update.goalRace = race
            return await self.save(update, note: race == nil ? "Goal race deleted" : "Goal race saved")
        }
        let outcome = await send(opened)
        guard case let .changedElsewhere(newer?) = outcome else { return outcome }
        // Another device deleted the goal too, and it also changed the weeks.
        if race == nil, newer.goalRace == nil { return .saved }
        guard let opened, newer.goalRace == opened.goalRace else { return outcome }
        return await send(newer)
    }

    /// Deletes the goal race. With `andRuns`, it first removes the open runs that the plan made, from today on.
    ///
    /// A run that the runner changed is locked and stays, as after a new plan. The goal goes last: after a failure it is
    /// still there, so the runner can try again. A second try reads the runs again and removes only what is left.
    func deleteGoal(from opened: TrainingPlan?, andRuns: Bool) async -> PlanSave {
        guard andRuns else { return await saveGoal(nil, from: opened) }
        if let planSaveRefusal { return .notSaved(planSaveRefusal) }
        let epoch = sessionEpoch
        // The runs of a goal that the runner did not see must stay.
        let planFailure = await readPlan()
        guard epoch == sessionEpoch else { return .notSaved("") }
        if let planFailure { return .notSaved("Planned runs not removed. \(planFailure.message)") }
        if let newer = trainingPlan, newer.goalRace != nil, newer.goalRace != opened?.goalRace { return .changedElsewhere(newer) }
        let runsFailure = await removePlanRuns()
        guard epoch == sessionEpoch else { return .notSaved("") }
        if let runsFailure {
            if runsFailure == .unauthorized { signInRequired = true }
            log(.failed, runsFailure.message)
            return .notSaved("Planned runs not removed. \(runsFailure.message)")
        }
        let outcome = await saveGoal(nil, from: trainingPlan)
        guard case let .notSaved(reason) = outcome, epoch == sessionEpoch else { return outcome }
        return .notSaved("Planned runs removed. Goal not deleted. \(reason)")
    }

    /// Removes the open runs of the plan from today on, also the ones after the weeks that this phone holds.
    private func removePlanRuns() async -> PhoneAPIError? {
        let isOpen = { (run: ScheduledRun) in run.origin == .plan && !run.isLocked && run.status == .planned && run.date >= self.today }
        guard let api else {
            schedule?.merge([], deletedIds: Set((schedule?.runs ?? []).filter(isOpen).map(\.id)))
            sharedStateDidChange()
            return nil
        }
        let epoch = sessionEpoch
        await writesToEnd()
        do throws(PhoneAPIError) {
            let last = IsoDay.adding(Self.longestScheduleDays, to: today) ?? today
            let removals = try await api.scheduledRuns(from: today, to: last).items.filter(isOpen).map(\.removal)
            for start in stride(from: 0, to: removals.count, by: Self.largestScheduleWrite) {
                guard epoch == sessionEpoch else { return nil }
                _ = try await api.write(Array(removals[start..<min(start + Self.largestScheduleWrite, removals.count)]))
                recordWrite(.scheduledRuns)
            }
        } catch {
            if epoch == sessionEpoch { await readRunsOfPlan() }
            return error
        }
        guard epoch == sessionEpoch else { return nil }
        await readRunsOfPlan()
        return nil
    }

    /// The largest number of days in one read of the scheduled runs, and of writes in one batch.
    private static let longestScheduleDays = 400
    private static let largestScheduleWrite = 200

    /// Sends the plan. The phone refuses the change until `GET /plan` succeeded, so a failed load never replaces the plan of the server.
    private func save(_ update: TrainingPlanUpdate, note: String) async -> PlanSave {
        if let planSaveRefusal { return .notSaved(planSaveRefusal) }
        let epoch = sessionEpoch
        guard let api else {
            trainingPlan = TrainingPlan(
                goalRace: update.goalRace, blockWeeks: update.blockWeeks, adaptations: update.adaptations,
                updatedAt: Int64(now().timeIntervalSince1970 * 1000), changeSeq: (trainingPlan?.changeSeq ?? 0) + 1,
                generation: trainingPlan?.generation.map { _ in PlanGeneration(stale: true) }
            )
            log(.edited, note)
            return .saved
        }
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.savePlan(update) }
        guard epoch == sessionEpoch else { return .notSaved("") }
        switch result {
        case let .success(saved):
            lostPlan = nil
            take(saved)
        case .failure(.conflict):
            if let failure = await readPlan() { return .notSaved(failure.message) }
            guard epoch == sessionEpoch else { return .notSaved("") }
            let lost = lostPlan
            lostPlan = nil
            // The server can have this change from an earlier send whose answer was lost.
            if let stored = trainingPlan, update.isStored(in: stored) { break }
            // The newer plan is an earlier send of this phone, and the runner changed the values after it.
            if let stored = trainingPlan, let lost, lost.isStored(in: stored) {
                var next = update
                next.baseRevision = stored.revision
                return await save(next, note: note)
            }
            log(.failed, PhoneAPIError.conflict.message)
            return .changedElsewhere(trainingPlan)
        case let .failure(error):
            if error.isUncertain { lostPlan = update }
            if error == .unauthorized { signInRequired = true }
            log(.failed, error.message)
            return .notSaved(error.message)
        }
        log(.edited, note)
        return .saved
    }

    /// Takes the plan from the answer to a write. An answer that is older than the plan on the phone changes nothing.
    private func take(_ plan: TrainingPlan?) {
        guard let plan, plan.replaces(trainingPlan) else { return }
        trainingPlan = plan
        planLoadState = .loaded
        recordWrite(.plan)
        persist(trainingPlan, "training-plan")
    }

    // MARK: Plan generation

    /// Asks the server for the plan to the goal race without a write, and shows it in ``planBuild``.
    ///
    /// The plan of the server follows from the scheduled runs. The edits of this phone go first, so the generation sees them.
    func startPlanBuild() async {
        guard !isStoringPlan else { return }
        planBuildCount += 1
        let number = planBuildCount
        planBuild = PlanBuild(number: number, phase: .loading)
        guard let api else {
            planBuild?.phase = demoPlan().map(PlanBuild.Phase.ready) ?? .refused(.noGoal)
            return
        }
        let conflicts = editConflicts
        if planNeedsRead { await readPlanAgain() }
        guard planBuild?.number == number else { return }
        guard !planNeedsRead else {
            planBuild?.phase = .failed
            return
        }
        let allSent = await sendWaitingEdits(api)
        guard planBuild?.number == number else { return }
        guard editConflicts == conflicts else {
            planBuild?.phase = .changedElsewhere
            return
        }
        guard allSent else {
            planBuild?.phase = .editsNotSent
            return
        }
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.generatePlan() }
        guard planBuild?.number == number else { return }
        switch result {
        case let .success(plan): planBuild?.phase = .ready(plan)
        case let .failure(error): planBuild?.phase = failurePhase(error, else: .failed)
        }
    }

    /// Stores the shown plan on the server, and then reads its runs and the documents of the watch.
    ///
    /// The server refuses the write when the plan or a run changed after the dry run.
    func applyPlanBuild() async {
        guard canReachPlan, case let .ready(preview) = planBuild?.phase else { return }
        guard let api else {
            storeDemoPlan(preview)
            planBuild?.phase = .applied
            return
        }
        guard planWrites.isEmpty else { return await startPlanBuild() }
        planBuild?.phase = .applying(preview)
        let epoch = sessionEpoch
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.generatePlan(applyToken: preview.applyToken) }
        guard epoch == sessionEpoch else { return }
        var next = PlanBuild.Phase.applied
        switch result {
        case let .success(stored):
            take(stored.plan)
            // A read of the schedule from before the write has none of the new runs.
            recordWrite(.scheduledRuns)
            log(.edited, "Plan built")
            await readRunsOfPlan()
        case .failure(.conflict):
            log(.failed, PhoneAPIError.conflict.message)
            await readPlanAgain()
            next = .changedElsewhere
        case let .failure(error):
            planNeedsRead = true
            log(.failed, error.message)
            next = failurePhase(error, else: .notConfirmed)
        }
        guard epoch == sessionEpoch else { return }
        planBuild?.phase = next
    }

    /// Forgets the shown generation, unless the server stores it now. A plan that can be old on this phone gets a new read.
    func closePlanBuild() {
        guard !isStoringPlan else { return }
        planBuild = nil
        if planNeedsRead { Task { await readPlanAgain() } }
    }

    private func failurePhase(_ error: PhoneAPIError, else phase: PlanBuild.Phase) -> PlanBuild.Phase {
        if error == .unauthorized { signInRequired = true }
        if case let .refused(reason) = error { return .refused(reason) }
        return phase
    }

    /// Reads the plan, its runs and the documents of the watch.
    private func readPlanAgain() async {
        guard api != nil else { return }
        let epoch = sessionEpoch
        let failure = await readPlan()
        guard epoch == sessionEpoch else { return }
        await readRunsOfPlan()
        if failure != nil, epoch == sessionEpoch { planNeedsRead = true }
    }

    /// Reads the scheduled runs and the documents of the watch. ``planNeedsRead`` stays `true` after a failure.
    private func readRunsOfPlan() async {
        let epoch = sessionEpoch
        planNeedsRead = false
        await reloadSchedule(needsNewRuns: true)
        guard epoch == sessionEpoch else { return }
        await reloadPreparedRuns()
        guard epoch == sessionEpoch else { return }
        if scheduleState != .current { planNeedsRead = true }
    }

    /// Sends each edit of the plan that the server does not have. Returns `false` when one of them stays on this phone.
    private func sendWaitingEdits(_ api: PhoneAPI) async -> Bool {
        let epoch = sessionEpoch
        if hasUnsentPlanEdits {
            await migratePlanEdits(api, epoch: epoch)
            guard epoch == sessionEpoch, !hasUnsentPlanEdits else { return false }
            await reloadSchedule(needsNewRuns: true)
        }
        await writesToEnd()
        guard epoch == sessionEpoch else { return false }
        if dropPastSuggestions() { await reloadSchedule(needsNewRuns: true) }
        guard epoch == sessionEpoch else { return false }
        if planWrites.isEmpty { return true }
        if scheduleState != .current { await reloadSchedule() }
        for write in planWrites.failed where planWrites.failed.contains(write) { await send(write) }
        await writesToEnd()
        return epoch == sessionEpoch && planWrites.isEmpty
    }

    /// Waits until no write is on its way to the server.
    private func writesToEnd() async {
        while planWrites.isSending { await withCheckedContinuation { writeWaiters.append($0) } }
    }

    private func demoPlan() -> GeneratedPlan? {
        guard let trainingPlan, let library = workoutLibrary else { return nil }
        return DemoPlan.preview(plan: trainingPlan, scheduled: schedule?.runs ?? [], library: library, today: today)
    }

    private func storeDemoPlan(_ preview: GeneratedPlan) {
        trainingPlan = preview.plan
        schedule?.merge(DemoPlan.runs(of: preview, library: workoutLibrary ?? WorkoutLibrary()))
        sharedStateDidChange()
    }

    // MARK: Workouts for today

    /// What today holds, in the order in which it counts for the Today tab.
    enum TodayState: Equatable, Sendable {
        /// A planned run is still to come, also after a run without a plan.
        case planned
        /// The server linked each planned run of today to a recording.
        case done
        /// Today has a recording and no planned run.
        case recorded
        /// Today has no run.
        case open
    }

    var todayState: TodayState {
        let statuses = (schedule?.runs ?? []).filter { $0.date == today }.map(\.status)
        if statuses.contains(.planned) { return .planned }
        if statuses.contains(.done) { return .done }
        return runs.contains { $0.day == today } ? .recorded : .open
    }

    var isTodayOpen: Bool { todayState == .open }

    /// The request for the workouts of today, or `nil` when today has its run or the phone cannot ask the server.
    var suggestionRequest: SuggestionRequest? {
        guard isTodayOpen, canEditPlan else { return nil }
        return SuggestionRequest(session: sessionEpoch, facts: predictionFacts, plan: trainingPlan, schedule: schedule?.runs ?? [], date: today)
    }

    /// The workouts for today. An answer for another day, another plan or other settings does not count.
    var suggestions: SuggestionState {
        guard let heldSuggestions, heldSuggestions.request == suggestionRequest else { return .idle }
        return heldSuggestions.state
    }

    /// Reads the workouts for today. Only the answer to the newest request counts.
    func loadSuggestions() async {
        guard let request = suggestionRequest else { return }
        if case .loaded = suggestions { return }
        guard let api else {
            heldSuggestions = (request, .loaded(DemoPlan.suggestions(library: workoutLibrary ?? WorkoutLibrary(), today: today)))
            return
        }
        suggestionReads += 1
        let number = suggestionReads
        heldSuggestions = (request, .loading)
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.todaySuggestions(date: request.date) }
        guard !Task.isCancelled, number == suggestionReads, request == suggestionRequest else { return }
        switch result {
        case let .success(answer):
            heldSuggestions = (request, answer.date == request.date ? .loaded(answer) : .failed)
        case let .failure(error):
            if error == .unauthorized { signInRequired = true }
            heldSuggestions = (request, .failed)
        }
    }

    // MARK: Prediction

    /// The facts of a prediction as they are on this phone now.
    private var predictionFacts: PredictionFacts {
        PredictionFacts(
            goalRace: trainingPlan?.goalRace, manualCpWatts: settings.cpMode == .manual ? settings.manualCpWatts : nil, runs: runsDigest
        )
    }

    /// The prediction for the present goal race, critical power and runs, or `nil` while the phone has none.
    ///
    /// The Fitness tab, the run review and the widget all read this value.
    var prediction: PredictionDocument? { storedPrediction?.document(for: predictionFacts) }

    /// `true` when the phone has no prediction for the present facts and no read is on its way.
    var predictionFailed: Bool { prediction == nil && predictionReads == 0 && !isSyncing }

    /// The change of the prediction that came with a run, or `nil` without a present prediction.
    func predictionEffect(of detail: RunDetail) -> PredictionEffect? {
        prediction?.effect(ofRun: detail.run.id, on: detail.run.day, stored: detail.predictionEffect)
    }

    /// Reads the prediction again.
    ///
    /// The server can answer for a goal race or a critical power that this phone does not have yet. The phone then reads
    /// the whole account.
    func reloadPrediction() async {
        guard let api else { return }
        let epoch = sessionEpoch
        let runs = runsDigest
        askedPrediction = predictionFacts
        predictionReads += 1
        var intake = Intake(number: versions.beginRequest())
        let result = await Self.attempt { () async throws(PhoneAPIError) in try await api.prediction() }
        guard epoch == sessionEpoch else { return }
        predictionReads -= 1
        applyPrediction(result, runs: runs, &intake)
        if intake.failures.contains(.unauthorized) { signInRequired = true }
        sharedStateDidChange()
        if intake.failures.isEmpty, prediction == nil, askedPrediction == predictionFacts, !isSyncing { await refresh() }
    }

    /// Follows each change of the goal race, the settings and the runs. A prediction for other facts gets a new read.
    ///
    /// A refresh reads the prediction itself, so nothing starts during a refresh or before the first one.
    private func predictionFactsDidChange() {
        guard let askedPrediction, askedPrediction != predictionFacts else { return }
        guard api != nil else { return updateDemoPrediction() }
        let epoch = sessionEpoch
        Task {
            guard epoch == sessionEpoch, !isSyncing, self.askedPrediction != predictionFacts else { return }
            await reloadPrediction()
        }
    }

    private func updateDemoPrediction() {
        guard let demoSeed else { return }
        let facts = predictionFacts
        askedPrediction = facts
        storedPrediction = StoredPrediction(
            DemoPlan.prediction(cp: demoSeed.cpWatts, manualCp: facts.manualCpWatts, goalRace: facts.goalRace, history: demoSeed.cpPoints),
            runs: facts.runs
        )
    }

    /// Stores a prediction for the runs of `runs`, a digest from the time of the request.
    private func applyPrediction(_ result: Result<PredictionDocument, PhoneAPIError>, runs: String, _ intake: inout Intake) {
        let number = intake.number
        apply(result, .prediction, &intake) {
            let stored = StoredPrediction($0, runs: runs)
            storedPrediction = stored
            persist(stored, "prediction", version: number)
        }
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
        if mode == .demo { return "Sign in first" }
        if session?.userId == nil { return "Sync first" }
        guard let mapManifest else { return "Sync first" }
        return mapManifest.available ? nil : "Not available yet"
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
        // A pack can be left from a route that another device deleted. The next good refresh removes it.
        storedPacks = packs.filter { pack in routes.contains { $0.id == pack.routeId } }
        offlinePackBytes = bytes
        freeDeviceBytes = Self.freeBytes()
        guard let api else { return }
        guard let manifest = try? await api.mapManifest(), epoch == sessionEpoch else { return }
        let tilesetChanged = mapManifest?.tilesetId != manifest.tilesetId
        mapManifest = manifest
        if tilesetChanged { bridges?.accountDocumentsChanged() }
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
    func mapSourceKey(for points: [GeoPoint], scheme: MapScheme) -> MapSourceKey {
        MapSourceKey(
            first: points.first, last: points.last, count: points.count, pack: pack(covering: points)?.regionId, owner: session?.ownerScope,
            online: mode == .live && mapNetwork.isConnected && mapManifest?.available == true, scheme: scheme
        )
    }

    /// The map style of `points`: a covering pack, else the tiles of the server, else `nil` for the drawn route.
    func mapStyle(for points: [GeoPoint], scheme: MapScheme) async -> ResolvedMapStyle? {
        if let pack = pack(covering: points) {
            _ = await packSession?.value
            return await MapStyleLoader.style(for: .pack(pack), store: tileStore, scheme: scheme)
        }
        guard mode == .live, mapNetwork.isConnected, let manifest = mapManifest, manifest.available, let base = api?.baseURL else { return nil }
        let source = MapTileSource.online(
            tiles: manifest.tileTemplate(apiBase: base),
            glyphs: manifest.labels ? MapTileManifest.glyphTemplate(apiBase: base) : nil
        )
        return await MapStyleLoader.style(for: source, store: tileStore, scheme: scheme)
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

    /// Resets the tile store for `session`, after the reset of the session before it.
    ///
    /// Without a session the store removes every pack. Before the server named the account, the store keeps the packs on
    /// disk and shows none. A download of an earlier session writes no byte, because the store refuses each write of an
    /// earlier generation.
    private func startPackSession(_ session: StoredSession?) {
        let previous = packSession
        let store = tileStore
        packSession = Task {
            _ = await previous?.value
            guard let session else { return await store.resetForSession(.nobody) }
            return await store.resetForSession(session.userId == nil ? .unknownAccount : .account(session.ownerScope))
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
            let targets = Dictionary(uniqueKeysWithValues: (runPlans[detail.run.id] ?? []).enumerated().map { ($0.offset, $0.element.target) })
            return RunStepResult.trimmed(detail.stepResults, to: trim, samples: detail.columns.samples, targets: targets)
        }
        if !detail.stepResults.isEmpty { return detail.stepResults }
        guard let steps = runPlans[detail.run.id], !steps.isEmpty else { return [] }
        return RunStepResult.derive(steps: steps, elapsedSec: detail.columns.elapsedSec, powerW: detail.columns.powerW)
    }

    /// The load, the fitness and the form of each day, or `nil` while no report covers the present runs.
    ///
    /// After a trim, a restore or a delete, the last report describes other runs, also after a restart.
    var fitness: FitnessReport? { versions.totalsAreCurrent ? fitnessReport : nil }

    /// The best efforts, or `nil` while no report covers the present runs.
    var records: RecordsReport? { versions.totalsAreCurrent ? recordsReport : nil }

    /// `true` while the totals that the phone has do not cover the present runs.
    var totalsAreOutOfDate: Bool { !versions.totalsAreCurrent }

    var today: String {
        _ = dayMark
        return IsoDay.string(from: now())
    }

    var isSyncing: Bool { sync == .syncing }

    func run(id: String) -> RunRecord? { runs.first { $0.id == id } }

    func shoe(id: String?) -> ShoeRecord? { id.flatMap { id in shoes.first { $0.id == id } } }

    var activeShoes: [ShoeRecord] { shoes.filter { !$0.isRetired } }

    /// The recorded runs for the plan week.
    private var recordedRuns: [RecordedRun] {
        runs.map { RecordedRun(id: $0.id, date: $0.day, km: $0.distanceM / 1000, scheduledRunId: $0.scheduledRunId) }
    }

    /// The planned runs from today that are not skipped and not done, oldest first.
    var upcomingRuns: [ScheduledRun] { PlanWeek.upcoming(schedule?.runs ?? [], today: today) }

    var nextRun: ScheduledRun? { upcomingRuns.first }

    /// The scheduled run with this identifier, or `nil` after a removal.
    func scheduledRun(id: String) -> ScheduledRun? { schedule?.runs.first { $0.id == id } }

    /// The days from Monday to Sunday of the week that holds `day`.
    func planWeek(containing day: String) -> [PlanDay] {
        PlanWeek.days(PlanWeek.dates(weekContaining: day), scheduled: schedule?.runs ?? [], recorded: recordedRuns, loads: dayLoads)
    }

    /// The days with a run whose load comes from the critical power of the other power source.
    var estimatedLoadDays: Set<String> { Set(runs.filter(\.isEstimatedLoad).map(\.day)) }

    /// The load of each day, or `nil` while ``fitness`` is `nil`.
    private var dayLoads: [String: LoadValue]? {
        fitness.map { LoadValue.byDay($0.series.map { ($0.date, $0.load) }, estimatedDays: estimatedLoadDays) }
    }

    /// The fitness series of the API, carried to today with a rest day for each day after its newest day.
    ///
    /// Without the rest days, fitness, fatigue and form would be the values of the last day with a run.
    /// The series is empty while the totals are out of date, and `nil` for an account without a load.
    var fitnessSeries: [FitnessModel.Day]? {
        if totalsAreOutOfDate { return [] }
        guard let series = fitness?.series, !series.isEmpty else { return nil }
        return FitnessModel.extended(series.map(\.day), through: today)
    }

    /// The load budget of the week that holds `day`: the budget of its block week, or else seven days at the fitness of today.
    private func loadBudget(weekContaining day: String) -> Double {
        if let week = blockWeek(containing: day) { return week.loadBudget }
        guard let fitnessLevel = fitnessSeries?.last?.fitness, fitnessLevel > 0 else { return 300 }
        return (fitnessLevel * 7 / 10).rounded() * 10
    }

    func weekSummary(containing day: String) -> PlanWeekSummary {
        PlanWeek.summary(planWeek(containing: day), loadBudget: loadBudget(weekContaining: day))
    }

    /// The kilometers and the load of the last 7 days, oldest first. The load is `nil` while ``fitness`` is `nil`.
    var lastSevenDays: [DayVolume] {
        var entries = runs.map { DayVolume(date: $0.day, km: $0.distanceM / 1000, load: 0) }
        entries += (dayLoads ?? [:]).map { DayVolume(date: $0.key, km: 0, load: $0.value) }
        return PlanWeek.dailyVolume(entries, endingOn: today, loadIsKnown: fitness != nil)
    }

    /// The power source whose scale the critical power of the server has, or `nil` when the server does not know one.
    var activePowerSource: RecordingPowerSource? { fitnessReport?.powerSource?.measured }

    /// The runs whose power is on the scale of the active source. A run with an unknown source counts.
    var runsOnActiveScale: [RunRecord] { runs.filter { $0.isOnScale(of: activePowerSource) } }

    /// The best power for each duration over the runs of the last 90 days on the scale of the active source.
    var powerEnvelope: [PowerCurvePoint] {
        let cutoff = IsoDay.adding(-90, to: today) ?? today
        return CriticalPowerFit.envelope(runsOnActiveScale.filter { $0.day >= cutoff }.map(\.bestPowers))
    }

    var cpFit: CriticalPowerFit? { CriticalPowerFit.fit(powerEnvelope) }

    /// The critical power in use for Today, Plan and Fitness: the manual value, or else the value of the server.
    ///
    /// The fit of the phone is not in use until the runner accepts the proposal. The targets of the workouts need a
    /// value, so the last value of the server stays in use while the totals are out of date. Screens show ``shownCp``.
    var currentCp: CriticalPowerInUse? { criticalPower(from: fitnessReport) }

    /// The critical power for the screens, or `nil` while the value of the server does not cover the present runs.
    var shownCp: CriticalPowerInUse? { criticalPower(from: fitness) }

    private func criticalPower(from report: FitnessReport?) -> CriticalPowerInUse? {
        CpConsent.inUse(
            isManual: settings.cpMode == .manual, manualWatts: settings.manualCpWatts, manualSource: settings.manualCpSource?.measured,
            serverWatts: report?.latestCpWatts, serverSource: report?.powerSource?.measured
        )
    }

    /// The unit of every distance and pace on the phone screens.
    var units: DistanceUnitChoice { settings.distanceUnit }

    /// The best efforts of each standard distance, all time.
    func efforts(distanceM: Int, currentYear: Bool = false) -> [EffortRecord] {
        guard let set = records?.distances.first(where: { $0.distanceM == distanceM }) else { return [] }
        return currentYear ? set.currentYear : set.allTime
    }

    /// The runs with a time at this distance that the server could not read. One of them can be the record.
    func unreadableTimes(distanceM: Int) -> [String]? { records?.distances.first { $0.distanceM == distanceM }?.unreadableIds }

    /// The share of the work time in the target, from 0 to 1, or `nil` without a target.
    func inTargetShare(_ detail: RunDetail) -> Double? {
        RunStepResult.inTargetShare(stepResults(for: detail))
    }

    // MARK: Private

    /// Stores a run detail from a trim or a restore, with its new summary in the run list.
    ///
    /// The load, the best efforts and the shoe distance follow from the runs. The server computes them for an
    /// account, so the phone fetches them again. The demo computes its own.
    private func storeDetail(_ served: RunDetail) {
        serverRead([served.id], .runs)
        let detail = completed(served)
        let previous = run(id: detail.run.id)
        details[detail.run.id] = detail
        persist(detail, Self.detailKey(detail.run.id))
        replaceRun(detail.run, isMeasuredWrite: true)
        if api != nil {
            Task { await refresh() }
        } else if let previous {
            rebuildDemoTotals(shoeId: detail.run.shoeId, addedMeters: detail.run.distanceM - previous.distanceM)
            sharedStateDidChange()
        }
    }

    /// Computes the totals of the demo from its present runs, and moves the shoe by `addedMeters`.
    private func rebuildDemoTotals(shoeId: String?, addedMeters: Double) {
        guard let demoSeed else { return }
        let trims = demoOriginals.compactMap { id, original in details[id].map { (original: original, trimmed: $0) } }
        (fitnessReport, recordsReport) = DemoSeed.totals(of: demoSeed, presentRunIds: Set(runs.map(\.id)), trims: trims)
        if let index = shoes.firstIndex(where: { $0.id == shoeId }) {
            shoes[index].loggedKm = max(0, shoes[index].loggedKm + addedMeters / 1000)
        }
    }

    /// Puts a summary that the server sent for one run in the run list. Returns `true` when its measured values changed.
    ///
    /// A summary that is older than the one in the list changes nothing.
    @discardableResult
    private func replaceRun(_ updated: RunRecord, isMeasuredWrite: Bool = false) -> Bool {
        recordWrite(.runs)
        guard let index = runs.firstIndex(where: { $0.id == updated.id }), updated.changeSeq >= runs[index].changeSeq else { return false }
        var next = runs
        next[index] = updated
        let changed = setRuns(next, isMeasuredWrite: isMeasuredWrite)
        sharedStateDidChange()
        return changed
    }

    /// Sets and stores the runs. Returns `true` when a run is new or gone, or when a measured value changed.
    ///
    /// The totals on the phone then describe other runs. The caller first gives `versions` the event of the new value.
    @discardableResult
    private func setRuns(_ next: [RunRecord], isMeasuredWrite: Bool = false) -> Bool {
        let changed = isMeasuredWrite || Self.measures(next) != Self.measures(runs)
        runs = next
        if changed, mode == .live { versions.recordMeasuredChange() }
        persist(runs, "runs", version: versions.runsMeasuredAt)
        return changed
    }

    private static func measures(_ runs: [RunRecord]) -> [String: RunRecord] {
        Dictionary(runs.map { ($0.id, $0.measured) }, uniquingKeysWith: { first, _ in first })
    }

    /// Notes a form that shows the errors of its own saves.
    func formOpened(_ form: UUID) {
        guard !openForms.contains(form) else { return }
        openForms.append(form)
        errorMessage = nil
    }

    /// Notes the end of a form. An error that the runner saw there does not show again.
    func formClosed(_ form: UUID) {
        if openForms.last == form { errorMessage = nil }
        openForms.removeAll { $0 == form }
    }

    /// Notes that the server has a write of this phone. The time of the last contact follows it.
    private func recordWrite(_ document: AccountVersions.Document) {
        versions.recordWrite(document)
        if api != nil, case .synced = sync { sync = .synced(now()) }
    }

    /// Shows the error of a request. A request of an earlier session, a request that the phone stopped and a passkey check
    /// that the runner closed show nothing.
    @discardableResult
    private func fail(_ error: PhoneAPIError, epoch: Int) -> Bool {
        guard epoch == sessionEpoch, error != .cancelled, error != .passkeyCheck(.dismissed) else { return false }
        errorMessage = error.message
        log(.failed, error.message)
        return false
    }

    /// Starts a session. The watch state of the earlier session never carries over. The watch record comes from the
    /// cache of the account, so the record of one account never acts on another.
    private func beginSession(api: PhoneAPI?, session: StoredSession?, mode: Mode) {
        sessionEpoch += 1
        passkeyCheck.sessionChanged()
        isExporting = false
        isSchedulingDeletion = false
        refreshedAt = nil
        resetOfflinePacks()
        watchState = .empty
        scheduleState = .unread
        planWrites.beginSession(sameAccount: session?.userId != nil && session?.userId == self.session?.userId)
        resumeWriteWaiters()
        planBuild = nil
        planNeedsRead = false
        editConflicts = 0
        heldSuggestions = nil
        askedPrediction = nil
        predictionReads = 0
        newItemIds = NewItemIds()
        lostRunEdits = [:]
        lostSettings = []
        lostPlan = nil
        unreadableIds = [:]
        conflictTimer?.cancel()
        conflictTimer = nil
        lostRunIds = []
        shownPlanDay = nil
        workoutLibraryFailed = false
        refusedTimeZone = nil
        self.api = api
        self.session = session
        leftSession = nil
        if let session {
            cache = caches.cache(scope: session.ownerScope)
            watchLink.record = watchRecord(scope: session.ownerScope) ?? WatchHandoffRecord()
        }
        wifiOnlyChoice = session.flatMap(storedWifiOnly)
        defaults.removeObject(forKey: Self.wifiOnlyPrefix)
        versions = api == nil ? AccountVersions() : cachedVersions()
        signInRequired = false
        watchLink.status = nil
        watchLink.message = nil
        self.mode = mode
        startPackSession(api == nil ? nil : session)
        bridges?.sessionChanged()
    }

    private func log(_ kind: SyncEvent.Kind, _ text: String) {
        let event = SyncEvent(id: UUID().uuidString, at: now(), kind: kind, text: text)
        syncLog.insert(event, at: 0)
        if syncLog.count > 50 { syncLog.removeLast(syncLog.count - 50) }
        persist(syncLog, "sync-log")
    }

    /// The versions of the cached documents. The numbers of the session go on from them.
    private func cachedVersions() -> AccountVersions {
        AccountVersions(
            runsMeasuredAt: cache.load([RunRecord].self, key: "runs")?.version,
            fitness: cache.load(FitnessReport.self, key: "fitness")?.version,
            records: cache.load(RecordsReport.self, key: "records")?.version,
            prediction: cache.load(StoredPrediction.self, key: "prediction")?.version
        )
    }

    /// The outcome of the responses of one refresh or request.
    private struct Intake {
        /// The number of the refresh or the request in `versions`.
        let number: Int
        var failures: [PhoneAPIError] = []
        /// `true` when a later write or a later request gave the value of a document.
        var overtaken = false
    }

    /// Stores the result of `GET /plan` and its load state.
    private func applyPlan(_ result: Result<TrainingPlan?, PhoneAPIError>, _ intake: inout Intake) {
        if Self.hasFailed(result), intake.number > versions.version(of: .plan) { planLoadState = .failed }
        apply(result, .plan, &intake) {
            trainingPlan = $0
            planLoadState = .loaded
            persist(trainingPlan, "training-plan")
        }
    }

    /// Gives a good response to `update`, unless the phone has a later value of the document.
    private func apply<Value>(
        _ result: Result<Value, PhoneAPIError>,
        _ document: AccountVersions.Document,
        _ intake: inout Intake,
        _ update: (Value) -> Void
    ) {
        switch result {
        case let .success(value):
            if versions.accept(document, from: intake.number) { update(value) } else { intake.overtaken = true }
        case let .failure(error):
            intake.failures.append(error)
        }
    }

    /// Gives a good list to `update`, with the earlier item for each item that the server could not read.
    private func applyList<Item: Identifiable & Sendable>(
        _ result: Result<ListAnswer<Item>, PhoneAPIError>,
        _ document: AccountVersions.Document,
        earlier: [Item],
        _ intake: inout Intake,
        _ update: ([Item]) -> Void
    ) where Item.ID == String {
        apply(result, document, &intake) { answer in
            setUnreadable(answer.unreadableIds, document)
            update(answer.items(keeping: earlier))
        }
    }

    /// `true` for a request that the server or the network failed. A request that the phone stopped has no result.
    private static func hasFailed<Value>(_ result: Result<Value, PhoneAPIError>) -> Bool {
        if case let .failure(error) = result { error != .cancelled } else { false }
    }

    private nonisolated static func attempt<Value: Sendable>(
        _ operation: @Sendable () async throws(PhoneAPIError) -> Value
    ) async -> Result<Value, PhoneAPIError> {
        do { return .success(try await operation()) } catch { return .failure(error) }
    }

    /// Writes a value to the cache. The demo data stays in memory only. A failed write shows the storage warning.
    private func persist<Value: Encodable>(_ value: Value, _ key: String, version: Int = 0) {
        guard mode == .live else { return }
        do {
            try cache.save(value, key: key, version: version, now: now())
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

    /// The keys of the files that a new session of the same account keeps: the plan edits that are not on the server
    /// yet, and the watch record.
    private static let pendingKeys = PlanEditsMigration.pendingKeys.union([WatchHandoffRecord.cacheKey])

    /// The accounts whose pending files stay on this iPhone while the rest of the cache goes.
    private enum PendingOwner {
        case noAccount
        case account(scope: String)
        /// The server did not name the account of the new session yet.
        case everyAccount
    }

    /// Removes the caches of all accounts, except the files of `owner` with a key in ``pendingKeys``.
    /// A file that stays behind is in the folder of its account.
    private func clearCache(keepingPendingOf owner: PendingOwner) {
        clearOfflinePacks()
        do {
            switch owner {
            case .noAccount: try caches.clear()
            case let .account(scope): try caches.clear(keeping: Self.pendingKeys, of: scope)
            case .everyAccount: try caches.clear(keeping: Self.pendingKeys, of: nil)
            }
        } catch {
            storageFailures["cache"] = Self.reason(error)
        }
    }

    /// Removes the caches of other accounts and the files without an owner.
    ///
    /// Until the server names the account of the session, the pending files of each account stay in their folder.
    private func removeOtherCaches() {
        guard let session else { return }
        do {
            try caches.removeOthers(keeping: session.ownerScope, pending: session.userId == nil ? Self.pendingKeys : [])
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
        unreadableIds = cache.load([AccountVersions.Document: Set<String>].self, key: "unreadable")?.value ?? [:]
        runs = cache.load([RunRecord].self, key: "runs")?.value ?? []
        schedule = cache.load(ScheduledWindow.self, key: "scheduled-runs")?.value
        workoutLibrary = cache.load(WorkoutLibrary.self, key: "workouts")?.value
        fitnessReport = cache.load(FitnessReport.self, key: "fitness")?.value
        recordsReport = cache.load(RecordsReport.self, key: "records")?.value
        storedPrediction = cache.load(StoredPrediction.self, key: "prediction")?.value
        shoes = cache.load([ShoeRecord].self, key: "shoes")?.value ?? []
        routes = cache.load([RouteRecord].self, key: "routes")?.value ?? []
        stretches = cache.load([StretchRecord].self, key: "stretches")?.value ?? []
        settings = cache.load(SettingsRecord.self, key: "settings")?.value ?? .defaults
        watch = cache.load(WatchLink.self, key: "watch")?.value
        watchPlan = cache.load(WatchPlanDocuments.self, key: "watch-plan")?.value ?? WatchPlanDocuments()
        syncLog = cache.load([SyncEvent].self, key: "sync-log")?.value ?? []
        trainingPlan = cache.load(TrainingPlan.self, key: "training-plan")?.value
        keptCpFit = cache.load(Double.self, key: "cp-kept")?.value
        planLoadState = .unloaded
        if let saved = cache.load([RunRecord].self, key: "runs")?.savedAt { sync = .offline(saved) }
        sharedStateDidChange()
    }

    private func loadDemo() {
        beginSession(api: nil, session: nil, mode: .demo)
        watchPlan = WatchPlanDocuments()
        watchLink.record = WatchHandoffRecord()
        let seed = DemoSeed.make(today: today)
        demoSeed = seed
        runs = seed.runs
        runPlans = seed.runPlans
        details = [:]
        schedule = ScheduledWindow(from: "0000-01-01", to: "9999-12-31", runs: seed.scheduled)
        scheduleState = .current
        workoutLibrary = seed.library
        fitnessReport = seed.fitness
        recordsReport = seed.records
        shoes = seed.shoes
        routes = seed.routes
        stretches = seed.stretches
        settings = .defaults
        watch = seed.watch
        recovery = seed.recovery
        syncLog = []
        trainingPlan = seed.plan
        planLoadState = .loaded
        updateDemoPrediction()
        accountSessions = []
        exportArchives = nil
        deletion = nil
        keptCpFit = nil
        demoOriginals = [:]
        errorMessage = nil
        sync = .synced(now())
        sharedStateDidChange()
    }

    private func clearState() {
        askedPrediction = nil
        runs = []
        runPlans = [:]
        details = [:]
        schedule = nil
        workoutLibrary = nil
        fitnessReport = nil
        recordsReport = nil
        storedPrediction = nil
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
        exportArchives = nil
        deletion = nil
        keptCpFit = nil
        demoOriginals = [:]
        demoSeed = nil
        errorMessage = nil
        watchPlan = WatchPlanDocuments()
        watchLink.record = WatchHandoffRecord()
    }

    /// The cache key of the samples of a run. A hash keeps any run identifier a safe file name.
    private static func detailKey(_ runId: String) -> String {
        "run-" + String(SHA256.hex(Data(runId.utf8)).prefix(40))
    }
}
