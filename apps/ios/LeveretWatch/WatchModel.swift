import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import Observation

/// The state of the watch application outside a run: the pairing, the prepared runs and the upload queue.
///
/// Each account has its own upload queue. The model uploads only the queue of the account that
/// owns the stored token, with that token, so a pairing with another account never uploads the
/// recordings of the first account. When the watch loses its pairing, the model forgets the
/// prepared runs and closes the queue. The recordings stay on disk for a new pairing with the
/// same account.
@MainActor
@Observable
final class WatchModel {
    /// The pairing of the watch with an account.
    enum Pairing: Equatable {
        /// The build sets no API address.
        case noServer
        /// The watch has no token.
        case unpaired
        /// The watch asks the server for a code.
        case requesting
        /// The watch shows `code` and polls the server.
        case showing(WatchPairingCode)
        /// The last pairing attempt failed with `message`.
        case failed(String)
        /// The watch has a token in the Keychain.
        case paired
    }

    /// The state of the prepared runs fetch.
    enum Fetch: Equatable {
        case idle
        case loading
        case offline
    }

    /// The name and the length of a route on the watch, for the lists.
    struct RouteSummary: Equatable {
        let name: String
        let distanceM: Double
    }

    /// The state of one queued recording.
    enum UploadState: Equatable {
        case waiting
        case uploading
        /// The server refused the recording. A retry does not help.
        case refused(String)
        /// The network or the server failed. A retry can help.
        case failed
        /// The recording moves through the iPhone. The entry stays until a receipt for the same bytes.
        case viaPhone
    }

    private(set) var pairing: Pairing
    private(set) var runs: [RunPlan] = []
    /// The routes on the watch, by their file.
    private(set) var routes: [WatchRouteFile: RouteSummary] = [:]
    private(set) var fetch: Fetch = .idle
    private(set) var uploads: [UploadQueueEntry] = []
    private(set) var uploadStates: [String: UploadState] = [:]
    /// The upload queue of the paired account, or `nil` without a pairing or an application folder.
    private(set) var queue: UploadQueue?
    /// The newest run that stopped without a finish, until the runner resumes it or saves it as is.
    private(set) var interrupted: InterruptedRun?
    /// `true` when the last save as is of ``interrupted`` failed. The journal then stays on disk.
    private(set) var interruptedSaveFailed = false
    /// The start of the last upload pass, or `nil` before the first pass since the launch.
    private(set) var lastUploadAttempt: Date?
    /// The number of recordings in the queues of other accounts on this watch.
    private(set) var otherAccountRecordings = 0
    /// Runs after each change of the pairing, the prepared run cache or the upload queue, so the
    /// iPhone gets a new status.
    @ObservationIgnored var linkStateDidChange: @MainActor () -> Void = {}

    /// The queue of the paired account as the upload screen shows it, from the files on disk.
    var uploadSummary: UploadQueueSummary {
        guard let queue else {
            return UploadQueueSummary(entries: uploads, lastAttempt: lastUploadAttempt, otherAccountCount: otherAccountRecordings)
        }
        return UploadQueueSummary(
            entries: uploads,
            in: queue,
            lastAttempt: lastUploadAttempt,
            otherAccountCount: otherAccountRecordings
        )
    }

    /// `true` when the paired account owns this watch: the screens can show its pairing state.
    var isPaired: Bool { pairing == .paired }

    @ObservationIgnored private var serverURL: URL?
    @ObservationIgnored private var service: WatchService?
    /// The account of the stored token, or `nil` without a pairing.
    private var owner: String?
    /// The runs that the watch offered to the iPhone and for which no receipt came yet.
    private var relayedRunIds: Set<String> = []
    private var pairingTask: Task<Void, Never>?
    /// The number of the active pairing attempt. A cancel or a new attempt increments it, so the
    /// result of an older attempt is never applied.
    private var pairingAttempt = 0
    private var isUploading = false
    @ObservationIgnored private let routeStore = WatchFiles.routeStore()
    /// The route of the run on the screen. A new list of prepared runs does not remove its file.
    @ObservationIgnored var routeInUse: WatchRouteFile?
    /// The account of the iPhone. While it hides the plan, the watch keeps no prepared runs and no routes.
    @ObservationIgnored private var phoneAccount = WatchModel.loadPhoneAccount() {
        didSet { Self.storePhoneAccount(phoneAccount) }
    }

    init() {
        serverURL = WatchFiles.apiBaseURL()
        guard let serverURL else {
            service = nil
            pairing = .noServer
            return
        }
        service = WatchService(serverURL: serverURL, token: { TokenStore.read() })
        if TokenStore.read() != nil, let owner = TokenStore.readOwner() {
            pairing = .paired
            activate(owner: owner)
            if let cached = PreparedRunCache.load() {
                runs = cached.runs.map(RunPlan.init)
            }
            reloadRoutes()
        } else {
            // A token without its account comes from an older build. The watch must pair again.
            TokenStore.delete()
            pairing = .unpaired
            removePlan()
        }
    }

    /// Asks for a pairing code and polls every 3 seconds until a runner claims it or it expires.
    func startPairing() {
        guard let service else { return }
        pairingTask?.cancel()
        pairingAttempt += 1
        let attempt = pairingAttempt
        pairing = .requesting
        pairingTask = Task { [weak self] in
            let code: WatchPairingCode
            do {
                code = try await service.requestPairingCode()
            } catch {
                guard let self, self.isActive(attempt) else { return }
                self.pairing = .failed(Self.message(error))
                return
            }
            guard let self, self.isActive(attempt) else { return }
            self.pairing = .showing(code)
            await self.poll(code, service: service, attempt: attempt)
        }
    }

    /// Stops the pairing poll. A claim that arrives later is not applied.
    func cancelPairing() {
        pairingAttempt += 1
        pairingTask?.cancel()
        pairingTask = nil
        switch pairing {
        case .showing, .requesting: pairing = .unpaired
        case .noServer, .unpaired, .failed, .paired: break
        }
    }

    /// Fetches the prepared runs with their routes and keeps them on disk. Without a network the old runs stay.
    func refreshRuns() async {
        guard let service, let owner, pairing == .paired, !phoneAccount.hidesPlan else { return }
        fetch = .loading
        do {
            let document = try await service.preparedRuns(today: WatchDay.today())
            guard self.owner == owner else { return }
            fetch = .idle
            guard !phoneAccount.hidesPlan else { return }
            store(document, generatedAtMs: Int64(Date().timeIntervalSince1970 * 1000))
        } catch .unauthorized {
            if self.owner == owner { unpair() }
        } catch {
            if self.owner == owner { fetch = .offline }
        }
    }

    /// Shows a recording that a run put in the queue, and starts the upload without waiting for it.
    func recordingQueued() {
        reloadUploads()
        Task { await uploadPending() }
    }

    /// Uploads each queued recording of the paired account in order, with the token of that account.
    /// The model removes a recording from the queue only after a receipt for the same run and SHA-256.
    func uploadPending() async {
        guard let serverURL, let queue, let owner, let token = TokenStore.read(), pairing == .paired, !isUploading else {
            return
        }
        // The token is fixed for this pass, so a new pairing during an upload cannot send these recordings.
        let uploader = WatchService(serverURL: serverURL, token: { token })
        isUploading = true
        defer { isUploading = false }
        reloadUploads()
        if !uploads.isEmpty { lastUploadAttempt = Date() }
        for entry in uploads {
            guard self.owner == owner else { return }
            if case .refused = uploadStates[entry.runId] { continue }
            uploadStates[entry.runId] = .uploading
            let data: Data
            do {
                data = try queue.recording(runId: entry.runId)
            } catch {
                uploadStates[entry.runId] = .refused("Recording damaged")
                continue
            }
            let result: WatchUploadResult
            do {
                result = try await uploader.uploadRecording(runId: entry.runId, sha256: entry.sha256, data: data)
            } catch .unauthorized {
                if self.owner == owner { unpair() }
                return
            } catch {
                if self.owner == owner { uploadStates[entry.runId] = relayedRunIds.contains(entry.runId) ? .viaPhone : .failed }
                break
            }
            guard self.owner == owner else { return }
            switch result {
            case let .stored(runId, sha256, _):
                if (try? queue.acknowledge(entry, receiptRunId: runId, receiptSha256: sha256)) == true {
                    uploadStates[entry.runId] = nil
                    relayedRunIds.remove(entry.runId)
                } else {
                    uploadStates[entry.runId] = .refused("Receipt does not match")
                }
            case .conflict:
                uploadStates[entry.runId] = .refused("Server has another recording")
            case let .rejected(message):
                uploadStates[entry.runId] = .refused(message)
            }
        }
        reloadUploads()
    }

    /// Saves the interrupted run as is: its journal becomes a queued recording.
    ///
    /// Returns `true` when the queue accepted the recording, or the journal had no sample. Only then
    /// the model forgets the interrupted run. After a failure the run stays, so the runner can try again.
    @discardableResult
    func saveInterrupted() -> Bool {
        guard let run = interrupted else { return false }
        guard let queue else {
            interruptedSaveFailed = true
            return false
        }
        switch RunJournal.save(run, into: queue) {
        case .queued, .empty:
            interrupted = nil
            interruptedSaveFailed = false
            recordingQueued()
            return true
        case .failed:
            interruptedSaveFailed = true
            return false
        }
    }

    /// Forgets the interrupted run after a resume took over its journal.
    func clearInterrupted() {
        interrupted = nil
        interruptedSaveFailed = false
    }

    /// Clears a refused state, so the next upload tries the entry again.
    func retry(runId: String) {
        uploadStates[runId] = nil
    }

    /// Clears every refused and failed state, and starts an upload pass of the full queue.
    func retryAll() async {
        uploadStates = uploadStates.filter { $0.value == .uploading || $0.value == .viaPhone }
        await uploadPending()
    }

    // MARK: iPhone link

    /// The account of the stored token, or `nil` without a pairing.
    var ownerId: String? { owner }

    /// The state of the direct upload of each queued run, for the relay policy.
    var directUploadStates: [String: DirectUploadState] {
        uploadStates.compactMapValues { state in
            switch state {
            case .failed: .retryableFailure
            case .refused: .refused
            case .waiting, .uploading, .viaPhone: nil
            }
        }
    }

    /// The names of the prepared runs, by prepared run identifier, for the title of a relayed recording.
    var preparedRunTitles: [String: String] {
        Dictionary(runs.compactMap { run in run.preparedRunId.map { ($0, run.name) } }, uniquingKeysWith: { first, _ in first })
    }

    /// Stores a credential that the iPhone handed over, after the checks of `WatchPairingPlan`.
    ///
    /// A success cancels a running code poll, opens the queue of the account and starts a fetch and an upload.
    func adopt(_ handoff: WatchCredentialHandoff) -> WatchCredentialResult.Outcome {
        let build = WatchFiles.buildAPIBaseURL()?.absoluteString
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        if let outcome = WatchPairingPlan.check(handoff, buildServer: build, ownerId: owner, nowMs: nowMs) { return outcome }
        guard let url = URL(string: handoff.apiBaseURL) else { return .serverMismatch }
        guard TokenStore.save(token: handoff.sessionToken, owner: handoff.userId) else { return .keychainFailed }
        if build == nil { WatchFiles.storeHandoffServer(handoff.apiBaseURL) }
        pairingAttempt += 1
        pairingTask?.cancel()
        pairingTask = nil
        serverURL = url
        service = WatchService(serverURL: url, token: { TokenStore.read() })
        phoneAccount = WatchPhoneAccount()
        if owner != handoff.userId { activate(owner: handoff.userId) }
        pairing = .paired
        linkStateDidChange()
        Task {
            await refreshRuns()
            await uploadPending()
        }
        return .accepted
    }

    /// Replaces the prepared runs with the document of the iPhone when it is newer than the cache.
    func applyPreparedRuns(_ json: Data, generatedAtMs: Int64) {
        guard pairing == .paired, owner != nil else { return }
        if let cached = PreparedRunCache.generatedAtMs(), cached >= generatedAtMs { return }
        guard let document = Components.Schemas.PreparedRunSet.decode(
            json, generatedAt: generatedAtMs, today: WatchDay.today(), keepingRoutesOf: PreparedRunCache.load()
        ) else { return }
        store(document, generatedAtMs: generatedAtMs)
    }

    /// Takes the account of a context of the iPhone, and removes the plan when the iPhone left the account of the watch.
    ///
    /// The token and the upload queue stay, so the recordings still go to their owner.
    func receivePhoneAccount(_ accountId: String) -> WatchPhoneAccount.Action {
        var account = phoneAccount
        let action = account.receive(contextAccount: accountId, owner: pairing == .paired ? owner : nil)
        if account != phoneAccount { phoneAccount = account }
        if action == .removePlan { removePlan() }
        return action
    }

    /// Stores a route file of the iPhone. A route can arrive before the prepared run that names it.
    func receiveRoute(_ route: WatchRouteDocument) {
        guard pairing == .paired, !phoneAccount.hidesPlan, routeStore?.save(route) == true else { return }
        reloadRoutes()
        linkStateDidChange()
    }

    /// Shows the runs that the watch offered to the iPhone.
    func markRelayed(_ runIds: [String]) {
        for runId in runIds {
            relayedRunIds.insert(runId)
            switch uploadStates[runId] {
            case .uploading, .refused: break
            default: uploadStates[runId] = .viaPhone
            }
        }
    }

    /// Applies a receipt of the iPhone. `removed` is `true` when the queue removed the recording.
    func relayReceipt(_ receipt: RecordingRelayReceipt, removed: Bool) {
        relayedRunIds.remove(receipt.runId)
        switch receipt.outcome {
        case .stored:
            if removed { uploadStates[receipt.runId] = nil }
        case .conflict:
            uploadStates[receipt.runId] = .refused("Server has another recording")
        case let .rejected(message):
            uploadStates[receipt.runId] = .refused(message)
        case .hashMismatch, .accountMismatch:
            if uploadStates[receipt.runId] == .viaPhone { uploadStates[receipt.runId] = .failed }
        }
        reloadUploads()
    }

    /// The status of this watch for the iPhone.
    func linkStatus(deviceLabel: String, appliedSettingsSeq: Int?) -> WatchLinkStatus {
        WatchLinkStatus(
            ownerId: pairing == .paired ? owner : nil,
            needsCredential: pairing != .paired,
            heldRunIds: runs.compactMap(\.preparedRunId),
            heldGeneratedAtMs: pairing == .paired ? PreparedRunCache.generatedAtMs() : nil,
            pendingUploads: uploads.count,
            appliedSettingsSeq: appliedSettingsSeq,
            deviceLabel: deviceLabel,
            generatedAtMs: Int64(Date().timeIntervalSince1970 * 1000),
            routeHashes: routes.keys.map(\.hash).sorted(),
            preparedRunSetIds: runs.compactMap(\.preparedRunId)
        )
    }

    private func poll(_ code: WatchPairingCode, service: WatchService, attempt: Int) async {
        while isActive(attempt) {
            try? await Task.sleep(for: .seconds(3))
            guard isActive(attempt) else { return }
            if Date().timeIntervalSince1970 * 1000 > Double(code.expiresAt) {
                pairing = .failed("Code expired")
                return
            }
            let status: WatchPairingStatus
            do {
                status = try await service.pollPairing(code)
            } catch {
                continue
            }
            guard isActive(attempt) else { return }
            switch status {
            case .pending:
                continue
            case .expired:
                pairing = .failed("Code expired")
                return
            case let .claimed(token, userId):
                guard TokenStore.save(token: token, owner: userId) else {
                    pairing = .failed("Keychain refused the token")
                    return
                }
                pairingTask = nil
                phoneAccount = WatchPhoneAccount()
                activate(owner: userId)
                pairing = .paired
                linkStateDidChange()
                Task {
                    await refreshRuns()
                    await uploadPending()
                }
                return
            }
        }
    }

    /// `true` while `attempt` is the active pairing attempt and its task is not cancelled.
    private func isActive(_ attempt: Int) -> Bool {
        !Task.isCancelled && attempt == pairingAttempt
    }

    /// Opens the queue of `owner` and looks for runs that stopped without a finish.
    ///
    /// The model first removes each journal whose run is already in the queue: that run finished,
    /// and a resume would give a second recording for the same run. The newest interrupted run
    /// waits for the choice of the runner: resume or save as is. The model saves each older
    /// interrupted run as is, and removes each journal without a sample.
    private func activate(owner: String) {
        self.owner = owner
        queue = WatchFiles.uploadRoot().flatMap { try? UploadQueue.forOwner(owner, root: $0) }
        interrupted = nil
        interruptedSaveFailed = false
        if let queue {
            RunJournal.removeQueued(in: queue.journalDirectory, queue: queue)
            for run in RunJournal.interrupted(in: queue.journalDirectory) {
                if run.sampleCount > 0, interrupted == nil {
                    interrupted = run
                } else {
                    RunJournal.save(run, into: queue)
                }
            }
        }
        uploadStates = [:]
        relayedRunIds = []
        reloadUploads()
    }

    /// Forgets the token, the account, the prepared runs, the routes and the queue. The recordings stay on disk.
    private func unpair() {
        pairingAttempt += 1
        pairingTask?.cancel()
        pairingTask = nil
        TokenStore.delete()
        phoneAccount = WatchPhoneAccount()
        removePlan()
        owner = nil
        queue = nil
        interrupted = nil
        interruptedSaveFailed = false
        uploads = []
        uploadStates = [:]
        relayedRunIds = []
        pairing = .unpaired
        fetch = .idle
        linkStateDidChange()
    }

    /// Replaces the prepared runs, stores the routes of `document`, and removes each route that no run names.
    private func store(_ document: Components.Schemas.PreparedRunSet, generatedAtMs: Int64) {
        for route in document.routes {
            routeStore?.save(
                WatchRouteDocument(
                    id: route.id, hash: route.hash, name: route.name, distanceM: route.distanceM, polyline: route.polyline
                )
            )
        }
        PreparedRunCache.save(document, generatedAtMs: generatedAtMs)
        runs = document.runs.map(RunPlan.init)
        routeStore?.prune(keeping: Set(runs.compactMap(\.route) + [routeInUse, interrupted?.route].compactMap(\.self)))
        reloadRoutes()
        linkStateDidChange()
    }

    /// Removes the prepared runs and the routes from the screens and from the disk.
    private func removePlan() {
        PreparedRunCache.clear()
        routeStore?.removeAll()
        runs = []
        routes = [:]
    }

    private func reloadRoutes() {
        guard let routeStore else { return }
        if FileManager.default.fileExists(atPath: routeStore.directory.path) {
            _ = try? BackupExcludedFolder.markExcluded(routeStore.directory)
        }
        routes = Dictionary(
            routeStore.routes().map {
                (WatchRouteFile(routeId: $0.id, hash: $0.hash), RouteSummary(name: $0.name, distanceM: $0.distanceM))
            },
            uniquingKeysWith: { first, _ in first }
        )
    }

    private static let phoneAccountKey = "run.leveret.watch.phoneAccount"

    private static func loadPhoneAccount() -> WatchPhoneAccount {
        UserDefaults.standard.data(forKey: phoneAccountKey)
            .flatMap { try? JSONDecoder().decode(WatchPhoneAccount.self, from: $0) } ?? WatchPhoneAccount()
    }

    private static func storePhoneAccount(_ account: WatchPhoneAccount) {
        guard let data = try? JSONEncoder().encode(account) else { return }
        UserDefaults.standard.set(data, forKey: phoneAccountKey)
    }

    private func reloadUploads() {
        uploads = (try? queue?.pending()) ?? []
        otherAccountRecordings = WatchFiles.uploadRoot().map {
            UploadQueue.otherAccountRecordingCount(root: $0, excludingOwner: owner)
        } ?? 0
        linkStateDidChange()
    }

    private static func message(_ error: any Error) -> String {
        switch error as? WatchServiceError {
        case .rateLimited: return "Too many codes. Wait a minute."
        case .unauthorized: return "Not allowed"
        case .unavailable, nil: return "Cannot reach Leveret"
        }
    }
}
