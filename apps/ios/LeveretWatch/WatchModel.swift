import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import Observation

/// Asks the system for time to finish work when the application leaves the front.
///
/// The system gives this time only while the block runs, so the block waits for ``end()`` or for the end of the time.
private final class AwakeHold: Sendable {
    private let done = DispatchSemaphore(value: 0)

    init(reason: String) {
        ProcessInfo.processInfo.performExpiringActivity(withReason: reason) { [done] expired in
            if expired {
                done.signal()
            } else {
                done.wait()
            }
        }
    }

    func end() { done.signal() }
}

/// The state of the watch application outside a run: the pairing, the prepared runs and the upload queue.
///
/// Each account has its own upload queue. The model uploads only the queue of the account that
/// owns the stored token, with that token, so a pairing with another account never uploads the
/// recordings of the first account.
///
/// When the server ends the session, the model forgets the token and the prepared runs. The queue of
/// the account stays open, so the watch still records and the recordings wait for a new pairing with
/// the same account. After an unpairing by the runner, the model also closes the queue. The
/// recordings then stay on disk. The model never deletes a recording without a receipt.
@MainActor
@Observable
final class WatchModel {
    /// The pairing of the watch with an account.
    enum Pairing: Equatable {
        /// The build sets no API address.
        case noServer
        /// The watch has no account.
        case unpaired
        /// The server ended the session of the account. The watch still records for that account.
        case sessionEnded
        /// The watch asks the server for a code.
        case requesting
        /// The watch shows `code` and polls the server.
        case showing(WatchPairingCode)
        /// The last pairing attempt failed with `message`.
        case failed(String)
        /// The watch has a token in the Keychain.
        case paired
        /// The Keychain does not answer now. The watch keeps each stored item.
        case keychainLocked
    }

    /// The state of the prepared runs fetch.
    enum Fetch: Equatable {
        case idle
        case loading
        case offline
    }

    /// The state of one queued recording.
    enum UploadState: Equatable {
        case waiting
        case uploading
        /// The server refused the recording. A retry does not help.
        case refused(String)
        /// The server answered with an error. A later pass tries again.
        case serverError
        /// No answer came. A later pass tries again.
        case noConnection
        /// The recording moves through the iPhone. The entry stays until a receipt for the same bytes.
        case viaPhone
    }

    /// The state of the recording of one run.
    enum RecordingState: Equatable {
        case queued(UploadState)
        /// The disk refused the recording. The model keeps it in memory and tries again.
        case held
        /// The server has the recording.
        case sent
    }

    private(set) var pairing: Pairing
    private(set) var runs: [RunPlan] = []
    /// The names and the lengths of the routes on the watch.
    private(set) var routes = WatchRouteIndex()
    /// The sorted hashes of the route packs on the watch.
    private(set) var routePackHashes: [String] = []
    private(set) var fetch: Fetch = .idle
    private(set) var uploads: [UploadQueueEntry] = []
    private(set) var uploadStates: [String: UploadState] = [:]
    /// The start of each queued run that the watch can read.
    private(set) var uploadStarts: [String: RecordingCodec.Start] = [:]
    /// The runs with a receipt of the server since the launch.
    private(set) var sentRunIds: Set<String> = []
    /// The upload queue of the paired account, or `nil` without a pairing or an application folder.
    private(set) var queue: UploadQueue?
    /// The newest run that stopped without a finish, until the runner resumes it or saves it as is.
    private var offer: InterruptedOffer = .none
    private var interrupted: InterruptedRun? { offer.run }
    /// The number of interrupted runs that the model saved without a choice of the runner.
    private(set) var savedWithoutChoice = 0
    /// `true` when the last save as is of ``interrupted`` failed. The journal then stays on disk.
    private(set) var interruptedSaveFailed = false
    /// The start of the last upload pass, or `nil` before the first pass since the launch.
    private(set) var lastUploadAttempt: Date?
    /// The number of recordings in the queues of other accounts on this watch.
    private(set) var otherAccountRecordings = 0
    @ObservationIgnored private var refreshGate = RefreshGate()
    /// The finished runs that the disk refused, until the queue takes them.
    private var held: [HeldRecording] = []
    /// Runs after each change of the pairing, the prepared run cache or the upload queue, so the
    /// iPhone gets a new status.
    @ObservationIgnored var linkStateDidChange: @MainActor () -> Void = {}
    /// Takes the values of each new document of prepared runs that are not runs.
    @ObservationIgnored var documentAccepted: @MainActor (WatchDocumentValues) -> Void = { _ in }

    /// The queue of the paired account as the upload screen shows it, from the files on disk.
    var uploadSummary: UploadQueueSummary {
        guard let queue else {
            return UploadQueueSummary(entries: uploads, lastAttempt: lastUploadAttempt, otherAccountCount: otherAccountRecordings)
        }
        return UploadQueueSummary(
            entries: uploads,
            in: queue,
            // A held run of another account counts there, by its journal on disk.
            heldByteCounts: held.filter { $0.queue.directory == queue.directory }.map(\.run.data.count),
            lastAttempt: lastUploadAttempt,
            otherAccountCount: otherAccountRecordings
        )
    }

    /// `true` when the paired account owns this watch: the screens can show its pairing state.
    var isPaired: Bool { pairing == .paired }

    /// The number of finished runs that the disk refused and that the model tries to write again.
    var heldCount: Int { held.count }

    /// `true` when the watch has an account for a new recording.
    var canRecord: Bool { queue != nil }

    /// The state of the recording of a finished run on the summary screen.
    func recordingState(of runId: String) -> RecordingState {
        if sentRunIds.contains(runId) { return .sent }
        if held.contains(where: { $0.runId == runId }) { return .held }
        return .queued(uploadStates[runId] ?? .waiting)
    }

    @ObservationIgnored private let tokens = TokenStore()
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
    @ObservationIgnored private var uploadGate = UploadPassGate()
    @ObservationIgnored private var isEndingSessions = false
    @ObservationIgnored private let library = WatchFiles.planLibrary()
    /// The number of times that the plan went away. A result for an older number is late, and the model drops it.
    @ObservationIgnored private var planEpoch = 0
    /// The changes of the library that ``runs`` and ``routes`` show.
    @ObservationIgnored private var shownRunsRevision = 0
    @ObservationIgnored private var shownRoutesRevision = 0
    @ObservationIgnored private var planAcceptedAtMs: Int64?
    /// The route of the run on the screen. A new list of prepared runs does not remove its file.
    @ObservationIgnored var routeInUse: WatchRouteFile?
    /// The run that records at this moment, or `nil`. The model reads and saves no journal during a run.
    @ObservationIgnored private var activeRunId: String?
    /// `true` when the look for interrupted runs waits for the end of the active run.
    @ObservationIgnored private var recoveryWaits = false
    /// The account of the iPhone. While it hides the plan, the watch keeps no prepared runs and no routes.
    private var phoneAccount = WatchModel.loadPhoneAccount() {
        didSet { Self.storePhoneAccount(phoneAccount) }
    }

    init() {
        serverURL = WatchFiles.apiBaseURL()
        guard let serverURL else {
            service = nil
            pairing = .noServer
            return
        }
        service = WatchService(serverURL: serverURL, token: { [tokens] in tokens.read() })
        pairing = .keychainLocked
        loadPairing()
    }

    /// Reads the stored pairing again after the watch unlocks.
    func retryPairingIfLocked() {
        guard pairing == .keychainLocked else { return }
        loadPairing()
        if pairing != .keychainLocked {
            linkStateDidChange()
        }
    }

    private func loadPairing() {
        switch StoredWatchPairing(token: tokens.readToken(), owner: tokens.readOwnerSecret()) {
        case let .paired(owner):
            pairing = .paired
            activate(owner: owner)
            if phoneAccount.hidesPlan {
                removePlan()
            } else {
                // No run records at the launch, so the model can read the files here.
                let held = library.held()
                runs = WatchPreparedRunFiles.runs(held)
                routes = held.routes
                routePackHashes = held.packHashes
                planAcceptedAtMs = held.acceptedAtMs
            }
        case let .sessionEnded(owner):
            pairing = .sessionEnded
            activate(owner: owner)
            removePlan()
        case .unpaired:
            tokens.delete()
            pairing = .unpaired
            removePlan()
            reloadUploads()
        case .unavailable:
            pairing = .keychainLocked
        }
    }

    /// Asks for a pairing code and polls every 3 seconds until a runner claims it or it expires.
    func startPairing() {
        guard let service, pairing != .keychainLocked else { return }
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
        case .showing, .requesting, .failed: pairing = withoutToken
        case .noServer, .unpaired, .sessionEnded, .paired, .keychainLocked: break
        }
    }

    /// The pairing of a watch without a token.
    private var withoutToken: Pairing { owner == nil ? .unpaired : .sessionEnded }

    /// Loads the prepared runs, sends the recordings and ends the old sessions when the application comes to the
    /// front, at most one time per 30 seconds and never during a run.
    ///
    /// The model owns the work, so a view that goes away or an application that leaves the front stops no upload.
    func refreshAtFront(runOnScreen: Bool) {
        guard refreshGate.opens(at: Date().timeIntervalSince1970, runOnScreen: runOnScreen) else { return }
        Task { await endOldSessions() }
        guard pairing == .paired else { return }
        Task {
            await refreshRuns()
            await uploadPending()
        }
    }

    /// Fetches the prepared runs with their routes and keeps them on disk. Without a network the old runs stay.
    func refreshRuns() async {
        guard let service, let owner, let token = tokens.read(), pairing == .paired, !phoneAccount.hidesPlan else { return }
        fetch = .loading
        let epoch = planEpoch
        let request = await library.startRequest()
        do {
            let document = try await service.preparedRuns(today: WatchDay.today())
            guard self.owner == owner else { return }
            fetch = .idle
            guard epoch == planEpoch else { return }
            show(await WatchPreparedRunFiles.accept(answer: document, request: request, epoch: epoch, kept: keptRoutes, in: library), epoch: epoch)
        } catch .unauthorized {
            endSession(of: token)
        } catch .cancelled {
            if self.owner == owner { fetch = .idle }
        } catch {
            if self.owner == owner { fetch = .offline }
        }
    }

    /// Shows a recording that a run put in the queue, and starts the upload without waiting for it.
    func recordingQueued() {
        reloadUploads()
        Task { await uploadPending() }
    }

    /// A finished run that the upload queue refused, with the journal that stays until the queue takes the run.
    private struct HeldRecording {
        let run: FinishedWatchRun
        let queue: UploadQueue
        let journal: RunJournalWriter?
        var runId: String { run.recording.header.runId }
    }

    /// The seconds between two attempts to write a recording that the disk refused.
    private static let holdSeconds = 15.0

    /// Writes a finished run to `queue`, removes its journal and starts the upload.
    ///
    /// Returns `false` when the disk refused the recording. The model then keeps the run in memory and tries again
    /// until the disk has space. The journal stays on disk for the case that the application stops first.
    func queueRecording(_ run: FinishedWatchRun, in queue: UploadQueue, journal: RunJournalWriter?) -> Bool {
        let recording = HeldRecording(run: run, queue: queue, journal: journal)
        guard !write(recording) else { return true }
        held.append(recording)
        Task {
            while held.contains(where: { $0.runId == recording.runId }) {
                try? await Task.sleep(for: .seconds(Self.holdSeconds))
                guard write(recording) else { continue }
                held.removeAll { $0.runId == recording.runId }
            }
        }
        return false
    }

    private func write(_ recording: HeldRecording) -> Bool {
        let run = recording.run
        guard (try? recording.queue.enqueue(runId: recording.runId, sha256: run.sha256, recording: run.data)) != nil else { return false }
        recording.journal?.discard()
        recordingQueued()
        return true
    }

    /// Uploads each queued recording of the paired account in order, with the token of that account.
    /// The model removes a recording from the queue only after a receipt for the same run and SHA-256.
    ///
    /// No upload starts while a run records, or while the server allows no more requests of the account. The end of
    /// that run or of that wait starts the next pass.
    func uploadPending() async {
        guard activeRunId == nil, uploadGate.requestPass(at: Date()) else { return }
        repeat {
            await uploadPass()
        } while uploadGate.passEnded(at: Date())
    }

    /// The wait after the server refused a request because the account sent too many.
    private static let limitSeconds = 60.0

    /// Sends no recording for ``limitSeconds``, and then starts a pass.
    private func waitForLimit() {
        uploadGate.limit(until: Date().addingTimeInterval(Self.limitSeconds))
        Task {
            try? await Task.sleep(for: .seconds(Self.limitSeconds + 1))
            await uploadPending()
        }
    }

    /// Tries each waiting recording one time.
    ///
    /// An error of the server for one recording does not stop the others. The pass stops when each next recording
    /// would fail too. See `WatchServiceError.stopsUploads`.
    private func uploadPass() async {
        guard activeRunId == nil, let serverURL, let queue, let owner, let token = tokens.read(), pairing == .paired else { return }
        // The token is fixed for this pass, so a new pairing during an upload cannot send these recordings.
        let uploader = WatchService(serverURL: serverURL, token: { token })
        let awake = AwakeHold(reason: "Upload of the recordings")
        defer { awake.end() }
        reloadUploads()
        if !uploads.isEmpty { lastUploadAttempt = Date() }
        for entry in uploads {
            guard self.owner == owner else { return }
            guard activeRunId == nil else { break }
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
                endSession(of: token)
                return
            } catch .cancelled {
                if self.owner == owner { uploadStates[entry.runId] = nil }
                break
            } catch {
                guard self.owner == owner else { return }
                let failure: UploadState? = switch error {
                case .server: .serverError
                case .rateLimited: nil
                default: .noConnection
                }
                uploadStates[entry.runId] = relayedRunIds.contains(entry.runId) ? .viaPhone : failure
                if error == .rateLimited { waitForLimit() }
                guard error.stopsUploads else { continue }
                break
            }
            guard self.owner == owner else { return }
            switch result {
            case let .stored(runId, sha256, _):
                if (try? queue.acknowledge(entry, receiptRunId: runId, receiptSha256: sha256)) == true {
                    uploadStates[entry.runId] = nil
                    sentRunIds.insert(entry.runId)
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
            offer = .none
            interruptedSaveFailed = false
            recordingQueued()
            return true
        case .failed:
            interruptedSaveFailed = true
            return false
        }
    }

    /// Hides the offered run while a resume starts.
    func beginResume() {
        offer.beginResume()
    }

    /// Ends a resume attempt. A failed resume offers the run again, or saves it if another account is on the iPhone.
    func endResume(started: Bool) {
        offer.endResume(started: started)
        interruptedSaveFailed = false
        if !started {
            saveForOwner()
        }
    }

    /// The interrupted run that the watch shows, or `nil`.
    ///
    /// Without an account on the iPhone the run has no names. With another account the watch shows no run of the owner.
    var offeredRun: InterruptedRun? {
        switch phoneAccount.presence {
        case .owner: return interrupted
        case .signedOut: return interrupted?.withoutNames
        case .other: return nil
        }
    }

    /// The interrupted run with its full plan, for a resume. ``offeredRun`` is the same run for the screen.
    var runToResume: InterruptedRun? { phoneAccount.presence == .other ? nil : interrupted }

    /// `true` while an interrupted run can still need the workout session that the system kept.
    var hasInterruptedRun: Bool { interrupted != nil }

    /// `true` while the names of an interrupted run must not show.
    var hidesNames: Bool { phoneAccount.hidesPlan }

    /// Marks the run that records now. The model leaves its journal alone.
    func runStarted(runId: String) {
        activeRunId = runId
    }

    /// Ends the mark of ``runStarted(runId:)``, and does the recovery work that waited for the end of the run.
    func runEnded() {
        activeRunId = nil
        routeInUse = nil
        if recoveryWaits {
            findInterruptedRuns()
        } else {
            saveForOwner()
        }
    }

    /// Looks for runs that stopped without a finish. During a run this waits, because it reads each journal.
    ///
    /// The model first removes each journal whose run is already in the queue: that run finished,
    /// and a resume would give a second recording for the same run. The newest interrupted run
    /// waits for the choice of the runner: resume or save as is. The model saves each older
    /// interrupted run as is, and removes each journal without a sample.
    private func findInterruptedRuns() {
        recoveryWaits = activeRunId != nil
        guard let queue, !recoveryWaits else { return }
        RunJournal.removeQueued(in: queue.journalDirectory, queue: queue)
        // A held run is complete in memory. Its journal can lack samples, so it is not an interrupted run.
        let runs = RunJournal.interrupted(in: queue.journalDirectory).filter { run in !held.contains { $0.runId == run.identity.runId } }
        let choice = InterruptedRunChoice(runs, phone: phoneAccount.presence)
        offer = choice.offered.map(InterruptedOffer.offered) ?? .none
        for run in choice.saved { RunJournal.save(run, into: queue) }
        if phoneAccount.presence == .other, !choice.saved.isEmpty { savedWithoutChoice += 1 }
        reloadUploads()
    }

    /// Puts the interrupted run in the upload queue of its owner when the iPhone has another account.
    private func saveForOwner() {
        guard phoneAccount.presence == .other, interrupted != nil, activeRunId == nil, saveInterrupted() else { return }
        savedWithoutChoice += 1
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
            case .serverError, .noConnection: .retryableFailure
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
        guard pairing != .keychainLocked else { return .keychainFailed }
        let build = WatchFiles.buildAPIBaseURL()?.absoluteString
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        if let outcome = WatchPairingPlan.check(handoff, buildServer: build, ownerId: isPaired ? owner : nil, unpairedAtMs: unpairedAtMs, nowMs: nowMs) { return outcome }
        guard let url = URL(string: handoff.apiBaseURL) else { return .serverMismatch }
        guard tokens.save(token: handoff.sessionToken, owner: handoff.userId) else { return .keychainFailed }
        if build == nil { WatchFiles.storeHandoffServer(handoff.apiBaseURL) }
        pairingAttempt += 1
        pairingTask?.cancel()
        pairingTask = nil
        serverURL = url
        service = WatchService(serverURL: url, token: { [tokens] in tokens.read() })
        phoneAccount.link(owner: handoff.userId)
        if owner != handoff.userId { activate(owner: handoff.userId) }
        pairing = .paired
        unpairedByRunner = false
        linkStateDidChange()
        Task {
            await refreshRuns()
            await uploadPending()
        }
        return .accepted
    }

    /// Replaces the prepared runs with the document of the iPhone when it is newer than the cache.
    func applyPreparedRuns(_ json: Data, generatedAtMs: Int64) async {
        guard pairing == .paired, owner != nil, !phoneAccount.hidesPlan else { return }
        let epoch = planEpoch
        show(await WatchPreparedRunFiles.accept(context: json, contextMs: generatedAtMs, epoch: epoch, kept: keptRoutes, in: library), epoch: epoch)
    }

    /// Takes the account of a context of the iPhone, and removes the plan when the iPhone left the account of the watch.
    ///
    /// The token and the upload queue stay, so the recordings still go to their owner. A run in progress continues.
    /// This also holds after the session ended, because an interrupted run of the account can still be on the watch.
    func receivePhoneAccount(_ accountId: String) -> WatchPhoneAccount.Action {
        var account = phoneAccount
        let action = account.receive(contextAccount: accountId, owner: owner)
        if account != phoneAccount { phoneAccount = account }
        if action == .removePlan {
            removePlan()
            saveForOwner()
        }
        return action
    }

    /// Stores the route file at `url`, and removes that file. A route can arrive before the prepared run that names it.
    func receiveRoute(at url: URL, metadata: Data) async {
        guard pairing == .paired, !phoneAccount.hidesPlan else {
            try? FileManager.default.removeItem(at: url)
            return
        }
        let epoch = planEpoch
        guard let change = await library.receiveRoute(at: url, metadata: metadata, epoch: epoch) else { return }
        show(change, epoch: epoch)
        linkStateDidChange()
    }

    /// Stores the route pack file at `url`, and removes that file.
    func receiveRoutePack(at url: URL, metadata: Data) async {
        guard pairing == .paired, !phoneAccount.hidesPlan else {
            try? FileManager.default.removeItem(at: url)
            return
        }
        let epoch = planEpoch
        guard let change = await library.receiveRoutePack(at: url, metadata: metadata, epoch: epoch) else { return }
        show(change, epoch: epoch)
        linkStateDidChange()
    }

    /// The route with the line of `file`, read away from the main actor.
    nonisolated func route(_ file: WatchRouteFile) -> WatchRouteDocument? {
        library.routeStore.load(id: file.routeId, hash: file.hash)
    }

    /// The ground around `line`, the line of `file`, decoded away from the main actor. `nil` without a usable pack.
    nonisolated func routePack(_ file: WatchRouteFile, line: RouteLine) -> RoutePack? {
        library.routeStore.packData(hash: file.hash).flatMap { RoutePack(data: $0, line: line, routeHash: file.hash) }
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
            if removed {
                uploadStates[receipt.runId] = nil
                sentRunIds.insert(receipt.runId)
            }
        case .conflict:
            uploadStates[receipt.runId] = .refused("Server has another recording")
        case let .rejected(message):
            uploadStates[receipt.runId] = .refused(message)
        case .hashMismatch, .accountMismatch:
            if uploadStates[receipt.runId] == .viaPhone { uploadStates[receipt.runId] = .serverError }
        }
        reloadUploads()
    }

    /// The status of this watch for the iPhone.
    func linkStatus(deviceLabel: String, appliedSettingsSeq: Int?) -> WatchLinkStatus {
        WatchLinkStatus(
            ownerId: pairing == .paired ? owner : nil,
            needsCredential: pairing != .paired && pairing != .keychainLocked && !unpairedByRunner,
            heldRunIds: runs.compactMap(\.preparedRunId),
            heldGeneratedAtMs: pairing == .paired ? planAcceptedAtMs : nil,
            pendingUploads: uploads.count,
            appliedSettingsSeq: appliedSettingsSeq,
            deviceLabel: deviceLabel,
            generatedAtMs: Int64(Date().timeIntervalSince1970 * 1000),
            routeHashes: routes.hashes,
            preparedRunSetIds: runs.compactMap(\.preparedRunId),
            routePackHashes: routePackHashes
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
                guard tokens.save(token: token, owner: userId) else {
                    pairing = .failed("Keychain refused the token")
                    return
                }
                pairingTask = nil
                phoneAccount = WatchPhoneAccount()
                if owner != userId { activate(owner: userId) }
                pairing = .paired
                unpairedByRunner = false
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
    private func activate(owner: String) {
        self.owner = owner
        queue = WatchFiles.uploadRoot().flatMap { try? UploadQueue.forOwner(owner, root: $0) }
        offer = .none
        interruptedSaveFailed = false
        uploadStates = [:]
        relayedRunIds = []
        findInterruptedRuns()
        reloadUploads()
    }

    /// Forgets the token and the prepared runs after the server refused `token`. The account and its queue stay.
    ///
    /// A late refusal of an older token does not end a newer session.
    private func endSession(of token: String) {
        guard pairing == .paired, tokens.read() == token else { return }
        tokens.deleteToken()
        removePlan()
        uploadStates = uploadStates.filter { if case .refused = $0.value { true } else { false } }
        relayedRunIds = []
        pairing = .sessionEnded
        fetch = .idle
        reloadUploads()
    }

    /// Forgets the token, the account, the prepared runs, the routes and the queue on the request of the runner.
    /// The recordings stay on disk.
    ///
    /// The watch forgets them at once. The server ends the session now, or later when no answer comes. Returns `false`
    /// and keeps the pairing when the Keychain does not store the session for that logout.
    func unpair() -> Bool {
        guard activeRunId == nil, pairing != .keychainLocked, let serverURL else { return false }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        guard tokens.unpair(serverURL: serverURL, nowMs: nowMs) else { return false }
        unpairedByRunner = true
        unpairedAtMs = nowMs
        pairingAttempt += 1
        pairingTask?.cancel()
        pairingTask = nil
        phoneAccount = WatchPhoneAccount()
        removePlan()
        owner = nil
        queue = nil
        offer = .none
        interruptedSaveFailed = false
        uploadStates = [:]
        relayedRunIds = []
        pairing = .unpaired
        fetch = .idle
        reloadUploads()
        Task { await endOldSessions() }
        return true
    }

    /// Ends on the server the sessions that the runner ended with ``unpair()``, each with its own token.
    ///
    /// A token goes away after the answer of the server. Without an answer it stays for the next try.
    private func endOldSessions() async {
        guard !isEndingSessions else { return }
        isEndingSessions = true
        defer { isEndingSessions = false }
        guard var ended = tokens.readEnded(), !ended.isEmpty else { return }
        ended.prune(nowMs: Int64(Date().timeIntervalSince1970 * 1000), activeToken: tokens.read())
        tokens.saveEnded(ended)
        for session in ended.sessions {
            let service = WatchService(serverURL: session.serverURL, token: { session.token })
            guard (try? await service.endSession()) != nil else { continue }
            // Another unpairing can add a session during the request.
            guard var current = tokens.readEnded() else { continue }
            current.remove(token: session.token)
            tokens.saveEnded(current)
        }
    }

    private static let unpairedKey = "run.leveret.watch.unpairedByRunner"

    /// `true` after the runner unpaired the watch. The watch then asks the iPhone for no credential, because the
    /// iPhone would pair it again at once.
    private var unpairedByRunner: Bool {
        get { UserDefaults.standard.bool(forKey: Self.unpairedKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.unpairedKey) }
    }

    private static let unpairedAtKey = "run.leveret.watch.unpairedAtMs"

    /// The time of the last unpairing by the runner. It stays after a new pairing, because an old credential can come late.
    private var unpairedAtMs: Int64? {
        get { UserDefaults.standard.object(forKey: Self.unpairedAtKey) as? Int64 }
        set { UserDefaults.standard.set(newValue, forKey: Self.unpairedAtKey) }
    }

    /// The route files that must stay without a prepared run: of the active run and of the interrupted run.
    private var keptRoutes: Set<WatchRouteFile> { Set([routeInUse, interrupted?.route].compactMap(\.self)) }

    /// Shows new prepared runs, unless the plan went away or a later change is on the screen.
    private func show(_ update: WatchPreparedRunFiles.Update?, epoch: Int) {
        guard let update, epoch == planEpoch else { return }
        if update.change.revision > shownRunsRevision {
            shownRunsRevision = update.change.revision
            runs = update.runs
            documentAccepted(update.values)
        }
        show(update.change, epoch: epoch)
        linkStateDidChange()
    }

    private func show(_ change: WatchPlanLibrary.Change, epoch: Int) {
        guard epoch == planEpoch, change.revision > shownRoutesRevision else { return }
        shownRoutesRevision = change.revision
        routes = change.routes
        routePackHashes = change.packHashes
        planAcceptedAtMs = change.acceptedAtMs
    }

    /// Removes the prepared runs and the routes from the screens at once, and then from the disk.
    ///
    /// The next launch removes them again when the application stops before the files are gone.
    private func removePlan() {
        planEpoch += 1
        runs = []
        routes = WatchRouteIndex()
        routePackHashes = []
        planAcceptedAtMs = nil
        Task { [library, planEpoch] in await library.clear(epoch: planEpoch) }
    }

    private static let phoneAccountKey = "run.leveret.watch.phoneAccount"

    private static func loadPhoneAccount() -> WatchPhoneAccount {
        WatchPhoneAccount(stored: UserDefaults.standard.data(forKey: phoneAccountKey))
    }

    private static func storePhoneAccount(_ account: WatchPhoneAccount) {
        guard let data = try? JSONEncoder().encode(account) else { return }
        UserDefaults.standard.set(data, forKey: phoneAccountKey)
    }

    private func reloadUploads() {
        uploads = (try? queue?.pending()) ?? []
        uploadStarts = Dictionary(uploads.compactMap { entry in
            (uploadStarts[entry.runId] ?? queue?.start(of: entry)).map { (entry.runId, $0) }
        }, uniquingKeysWith: { first, _ in first })
        otherAccountRecordings = WatchFiles.uploadRoot().map {
            UploadQueue.otherAccountRecordingCount(root: $0, excludingOwner: owner)
        } ?? 0
        linkStateDidChange()
    }

    private static func message(_ error: any Error) -> String {
        switch error as? WatchServiceError {
        case .rateLimited: return "Too many codes. Wait a minute."
        case .unauthorized: return "Not allowed"
        case .server: return "Server error"
        case .cancelled, .unavailable, nil: return "Cannot reach Leveret"
        }
    }
}
