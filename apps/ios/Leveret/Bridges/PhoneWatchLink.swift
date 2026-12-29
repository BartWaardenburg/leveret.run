import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import UIKit

/// The link of the phone to its watch over WatchConnectivity.
///
/// The phone sends the prepared runs and the account settings as the application context. It reads the
/// status of the watch, pairs its own watch with a credential handoff, and uploads the recordings that
/// the watch relays through the phone.
@MainActor
final class PhoneWatchLink {
    /// The largest application context in bytes.
    private static let contextLimit = 60_000
    /// The start of the transfer identifier of a route file. A recording has a run identifier without it.
    private static let routeTransferPrefix = "route-"
    /// The start of the transfer identifier of a route pack file.
    private static let routePackTransferPrefix = "pack-"
    /// The time that a stored or failed relay stays on the screen.
    private static let relayHold: Duration = .seconds(10)
    /// The shortest time between two automatic pairing attempts.
    private static let autoPairCooldown: TimeInterval = 10 * 60

    private let session: any WatchLinkSession
    private let relay: PhoneRelayEngine
    private weak var model: LeveretPhoneModel?
    private var eventTask: Task<Void, Never>?
    private var clearTask: Task<Void, Never>?
    /// The offers of the relayed runs of this session, by run.
    private var offers: [String: RecordingRelayOffer] = [:]
    /// The last context that went to the watch, after the runs that did not fit left it.
    private var sentContext: WatchLinkContext?
    private var lastAutoPairAttempt: Date?
    /// An answer of the watch that came before the phone knew its account and the handoff of that account.
    private var earlyResult: WatchCredentialResult?
    /// The route files that went to the watch in this session. A new session starts with a new ledger.
    private var routeLedger = WatchRouteLedger()
    /// The route pack files that went to the watch in this session.
    private var routePackLedger = WatchRouteLedger()
    /// The hash and the file of each route transfer of this session that did not end, by transfer identifier.
    private var routeTransfers: [String: (hash: String, url: URL)] = [:]
    /// The hash, tileset hash, and file of each route pack transfer of this session that did not end, by transfer identifier.
    private var packTransfers: [String: (hash: String, tilesetHash: String, url: URL)] = [:]
    /// Active background fetches of route packs, keyed by route hash with a per-task token.
    private var packFetchTasks: [String: (id: UUID, task: Task<Void, Never>)] = [:]
    /// Last attempt time per `<routeHash>-<tilesetHash>` when refreshing a held pack for a new tileset.
    private var packRefreshAttemptMs: [String: Int64] = [:]
    /// Local cache of validated route packs on this iPhone.
    private let packCache: RoutePackCache
    /// Incremented on session change so in-flight pack fetches from an earlier session do not write or send.
    private var packFetchEpoch = 0

    init(
        session: any WatchLinkSession = WCWatchLinkSession(),
        packCacheDirectory: URL = PhoneWatchLink.defaultPackCacheDirectory
    ) {
        self.session = session
        relay = PhoneRelayEngine(session: session)
        packCache = RoutePackCache(directory: packCacheDirectory)
    }

    func start(model: LeveretPhoneModel) {
        guard eventTask == nil else { return }
        self.model = model
        relay.offerReceived = { [weak self] offer in self?.offerReceived(offer) }
        relay.phaseChanged = { [weak self] runId, phase in self?.phaseChanged(runId: runId, phase: phase) }
        relay.refreshRequested = { [weak model] in
            Task { await model?.refresh() }
        }
        relay.signInRequested = { [weak model] in model?.requireSignIn() }
        session.activate()
        let events = session.events
        eventTask = Task { [weak self] in
            for await event in events {
                await self?.handle(event)
            }
        }
        configureRelay()
    }

    func sceneBecameActive() {
        Task {
            await revokeStaleHandoff()
            await model?.sendRevokes()
            sendContext()
            evaluatePairing()
            await retryRelay()
        }
    }

    func sessionChanged() {
        configureRelay()
        offers = [:]
        routeTransfers.keys.forEach { session.cancelTransfer(runId: $0) }
        routeTransfers = [:]
        routeLedger = WatchRouteLedger()
        packFetchEpoch += 1
        cancelRoutePackWork(clearDelivered: false)
        routePackLedger = WatchRouteLedger()
        packCache.ensureOwner(model?.session?.userId)
        if let status = model?.watchLink.status { reportRoutes(status) }
        removeRouteFiles()
        removeRoutePackFiles()
        sentContext = nil
        lastAutoPairAttempt = nil
        cancelCredentialsOfOtherAccounts()
        sendContext()
        evaluatePairing()
        Task {
            await continueHandoff()
            await retryRelay()
        }
    }

    func accountDocumentsChanged() {
        sendContext()
        Task { await retryRelay() }
    }

    func watchSessionsRead() {
        evaluatePairing()
        Task { await model?.sendRevokes() }
    }

    /// Pairs the watch with the button of the pairing screen. The button clears the decline flag.
    func pairFromButton() async -> String? {
        guard let model else { return "Leveret is not ready" }
        model.setAutoPairDeclined(false)
        guard model.canPairWatchFromPhone else {
            return "Open Leveret on Apple Watch and keep it near this iPhone."
        }
        return await runHandoff(replacing: model.replaceableWatchId)
    }

    // MARK: Events

    private func handle(_ event: WatchLinkEvent) async {
        guard let model else { return }
        switch event {
        case let .stateChanged(state):
            model.setWatchLinkState(state)
            sendContext()
            evaluatePairing()
        case let .context(data):
            if case let .status(status) = WatchLinkEnvelope.decode(data) {
                model.setWatchStatus(status)
                reportRoutes(status)
                sendRoutes()
                sendRoutePacks()
                await withdrawHandoff(after: status)
                evaluatePairing()
            }
        case let .queued(data):
            if case let .credentialResult(result) = WatchLinkEnvelope.decode(data) {
                await handleResult(result)
            }
        case let .message(data):
            if case let .relayProgress(note) = WatchLinkEnvelope.decode(data) { progressNote(note) }
        case let .file(url, metadata):
            await withBackgroundTime { await self.relay.handleFile(at: url, metadata: metadata) }
        case let .transferFinished(runId, error):
            routeTransferFinished(runId, failed: error != nil)
            routePackTransferFinished(runId, failed: error != nil)
        case .transferProgress:
            break
        }
    }

    // MARK: Context

    /// Sends the prepared runs of the server and the settings of the account when they changed.
    ///
    /// After a sign-out it sends a context without an account, and the watch removes the plan and the routes.
    private func sendContext() {
        guard let model, session.state.isActivated, session.state.hasCounterpart else { return }
        let account = PhoneWatchAccount(
            userId: model.session?.userId, hasStoredServer: PhoneCredentials.device.serverURL != nil,
            canReadStorage: UIApplication.shared.isProtectedDataAvailable
        )
        switch account {
        case .unknown: return
        case .signedOut:
            packFetchEpoch += 1
            cancelRoutePackWork(clearDelivered: false)
            packCache.ensureOwner(nil)
            send(.signedOut)
        case let .signedIn(userId):
            packCache.ensureOwner(userId)
            send(accountContext(model, userId: userId))
            sendRoutes()
            sendRoutePacks()
        }
    }

    /// The context has the runs without their routes, because the routes can fill it. Each route goes as a file.
    private func accountContext(_ model: LeveretPhoneModel, userId: String) -> WatchLinkContext {
        let settings = model.settings
        let plan = model.watchPlan.outgoing
        return WatchLinkContext(
            accountId: userId,
            generatedAtMs: plan?.readAtMs ?? Int64(Date().timeIntervalSince1970 * 1000),
            preparedRunsJSON: plan?.nextRunsJSON,
            preparedRunSetJSON: plan?.runSetJSON,
            settings: WatchAccountSettings(
                changeSeq: settings.changeSeq, distanceUnit: settings.distanceUnit, powerDisplay: settings.powerDisplay.rawValue,
                powerSmoothingSec: settings.powerSmoothingSec, autoPauseEasy: settings.autoPauseEasy,
                cpWatts: model.currentCp?.watts
            )
        )
    }

    private func send(_ context: WatchLinkContext) {
        guard let fitted = context.fitted(maxBytes: Self.contextLimit),
              let payload = WatchLinkEnvelope.encode(.context(fitted))
        else { return }
        guard fitted != sentContext else { return }
        do {
            try session.updateContext(payload)
            sentContext = fitted
        } catch {
            sentContext = nil
        }
    }

    // MARK: Routes

    /// Gives the receipt of the watch to the ledgers. The receipt of a watch of another account does not count.
    private func reportRoutes(_ status: WatchLinkStatus) {
        guard let owner = status.ownerId, owner == model?.session?.userId else { return }
        routeLedger.report(status.routeHashes)
        routePackLedger.report(status.routePackHashes)
    }

    /// Sends the route files that the watch does not have, one file for each line of the runs in the sent context.
    /// The ledger waits before it sends a file again.
    private func sendRoutes() {
        guard let model, session.state.isActivated, session.state.hasCounterpart, let sentContext,
              let files = model.watchPlan.runSet?.routeFiles(in: sentContext), model.watchLink.status?.acceptsRoutes(of: model.session?.userId) == true
        else { return }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let missing = Set(routeLedger.hashesToSend(wanted: files.map(\.metadata.hash), nowMs: nowMs))
        for file in files where missing.contains(file.metadata.hash) {
            let name = UUID().uuidString
            let url = Self.routeFolder.appendingPathComponent("\(name).json")
            guard let metadata = file.metadata.encoded(),
                  (try? FileManager.default.createDirectory(at: Self.routeFolder, withIntermediateDirectories: true)) != nil,
                  (try? file.json.write(to: url, options: .atomic)) != nil
            else { continue }
            routeLedger.markSent(file.metadata.hash, nowMs: nowMs)
            routeTransfers[Self.routeTransferPrefix + name] = (file.metadata.hash, url)
            session.transferFile(at: url, runId: Self.routeTransferPrefix + name, metadata: metadata)
        }
    }

    /// Removes the sent file. A failed transfer can go again with the next context or the next status.
    private func routeTransferFinished(_ transferId: String, failed: Bool) {
        guard let transfer = routeTransfers.removeValue(forKey: transferId) else { return }
        if failed { routeLedger.markSent(transfer.hash, nowMs: 0) }
        try? FileManager.default.removeItem(at: transfer.url)
    }

    private static let routeFolder = FileManager.default.temporaryDirectory.appendingPathComponent("watch-routes", isDirectory: true)

    /// Removes the route files of the earlier session from this iPhone.
    private func removeRouteFiles() {
        try? FileManager.default.removeItem(at: Self.routeFolder)
    }

    // MARK: Route packs

    /// Fetches, caches, and transfers route packs for routes that the watch already holds.
    ///
    /// Older watch builds report `routePackHashes == nil` and receive no packs. Each pack waits until
    /// the watch reports the route hash in `routeHashes`, so route files never wait behind packs.
    private func sendRoutePacks() {
        guard let model, session.state.isActivated, session.state.hasCounterpart else { return }
        guard model.watchLink.status?.acceptsRoutes(of: model.session?.userId) == true else {
            cancelRoutePackWork(clearDelivered: model.watchLink.status != nil)
            return
        }
        guard let sentContext, let files = model.watchPlan.runSet?.routeFiles(in: sentContext) else { return }

        let wantedHashes = Set(files.map(\.metadata.hash))
        for (hash, entry) in packFetchTasks where !wantedHashes.contains(hash) {
            entry.task.cancel()
            packFetchTasks.removeValue(forKey: hash)
        }
        for (transferId, transfer) in packTransfers where !wantedHashes.contains(transfer.hash) {
            session.cancelTransfer(runId: transferId)
            packTransfers.removeValue(forKey: transferId)
            try? FileManager.default.removeItem(at: transfer.url)
        }
        if let allHashes = model.watchPlan.runSet?.routes.map(\.metadata.hash) {
            packCache.prune(keeping: Set(allHashes))
        }

        let readyFiles = files.filter { routeLedger.isOnWatch($0.metadata.hash) }
        guard !readyFiles.isEmpty else { return }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let tilesetId = model.mapManifest?.tilesetId
        let expectedTilesetHash = tilesetId.flatMap { $0.isEmpty ? nil : RoutePack.tilesetHash(of: $0) }
        let tilesetKey = expectedTilesetHash ?? ""

        var hashesToSend = Set(routePackLedger.hashesToSend(wanted: readyFiles.map(\.metadata.hash), nowMs: nowMs))
        var tilesetRefreshHashes: Set<String> = []
        if model.watchLink.status?.routePackHashes != nil, let expectedTilesetHash {
            for file in readyFiles {
                let hash = file.metadata.hash
                guard routePackLedger.isOnWatch(hash) else { continue }
                guard packCache.deliveredTileset(hash: hash) != expectedTilesetHash else { continue }
                if packTransfers.values.contains(where: { $0.hash == hash && $0.tilesetHash == expectedTilesetHash }) {
                    continue
                }
                let refreshKey = "\(hash)-\(expectedTilesetHash)"
                if let last = packRefreshAttemptMs[refreshKey], abs(nowMs - last) < WatchRouteLedger.resendAfterMs {
                    continue
                }
                hashesToSend.insert(hash)
                tilesetRefreshHashes.insert(hash)
            }
        }

        for file in readyFiles where hashesToSend.contains(file.metadata.hash) {
            let hash = file.metadata.hash
            guard packFetchTasks[hash] == nil else { continue }

            if let expectedTilesetHash, let cached = packCache.load(hash: hash, tilesetHash: expectedTilesetHash) {
                if tilesetRefreshHashes.contains(hash) {
                    packRefreshAttemptMs["\(hash)-\(expectedTilesetHash)"] = nowMs
                }
                transferRoutePack(cached.data, hash: hash, tilesetHash: cached.tilesetHash, nowMs: nowMs)
                continue
            }

            if packCache.isMarkedEmpty(hash: hash, tilesetKey: tilesetKey, nowMs: nowMs) {
                continue
            }

            guard let api = model.api else { continue }
            let routeId = file.metadata.routeId
            let ifNoneMatch = packCache.etag(hash: hash)
            let epoch = packFetchEpoch
            let cache = packCache
            let isTilesetRefresh = tilesetRefreshHashes.contains(hash)
            routePackLedger.markSent(hash, nowMs: nowMs)
            if isTilesetRefresh, let expectedTilesetHash {
                packRefreshAttemptMs["\(hash)-\(expectedTilesetHash)"] = nowMs
            }

            let taskId = UUID()
            let task = Task { [weak self] in
                defer {
                    if self?.packFetchTasks[hash]?.id == taskId {
                        self?.packFetchTasks.removeValue(forKey: hash)
                    }
                }
                do {
                    let answer = try await api.routePack(id: routeId, ifNoneMatch: ifNoneMatch)
                    guard !Task.isCancelled, let self, self.packFetchEpoch == epoch else { return }
                    let finishMs = Int64(Date().timeIntervalSince1970 * 1000)
                    switch answer {
                    case let .pack(data, etag):
                        guard let saved = cache.save(data, hash: hash, etag: etag) else { return }
                        self.transferRoutePack(saved.data, hash: hash, tilesetHash: saved.tilesetHash, nowMs: finishMs)
                    case .notModified:
                        guard !self.routePackLedger.isOnWatch(hash), let cached = cache.load(hash: hash) else { return }
                        self.transferRoutePack(cached.data, hash: hash, tilesetHash: cached.tilesetHash, nowMs: finishMs)
                    case .empty:
                        cache.markEmpty(hash: hash, tilesetKey: tilesetKey, nowMs: finishMs)
                    }
                } catch {
                    // Retry waits `WatchRouteLedger.resendAfterMs` before fetching again.
                }
            }
            packFetchTasks[hash] = (id: taskId, task: task)
        }
    }

    private func cancelRoutePackWork(clearDelivered: Bool) {
        packFetchTasks.values.forEach { $0.task.cancel() }
        packFetchTasks = [:]
        for (transferId, transfer) in packTransfers {
            session.cancelTransfer(runId: transferId)
            try? FileManager.default.removeItem(at: transfer.url)
        }
        packTransfers = [:]
        packRefreshAttemptMs = [:]
        if clearDelivered {
            packCache.clearDelivered()
        }
    }

    private func transferRoutePack(_ data: Data, hash: String, tilesetHash: String, nowMs: Int64) {
        guard let model, session.state.isActivated, session.state.hasCounterpart,
              model.watchLink.status?.acceptsRoutes(of: model.session?.userId) == true
        else { return }
        let fileMetadata = WatchRoutePackFile(hash: hash, tilesetHash: tilesetHash)
        let name = UUID().uuidString
        let url = Self.routePackFolder.appendingPathComponent("\(hash)-\(name).lrp")
        guard let metadata = fileMetadata.encoded(),
              (try? FileManager.default.createDirectory(at: Self.routePackFolder, withIntermediateDirectories: true)) != nil,
              (try? data.write(to: url, options: .atomic)) != nil
        else { return }
        routePackLedger.markSent(hash, nowMs: nowMs)
        let transferId = Self.routePackTransferPrefix + name
        packTransfers[transferId] = (hash: hash, tilesetHash: tilesetHash, url: url)
        session.transferFile(at: url, runId: transferId, metadata: metadata)
    }

    private func routePackTransferFinished(_ transferId: String, failed: Bool) {
        guard let transfer = packTransfers.removeValue(forKey: transferId) else { return }
        if failed {
            routePackLedger.markSent(transfer.hash, nowMs: 0)
            packRefreshAttemptMs.removeValue(forKey: "\(transfer.hash)-\(transfer.tilesetHash)")
        } else {
            packCache.markDelivered(hash: transfer.hash, tilesetHash: transfer.tilesetHash)
        }
        try? FileManager.default.removeItem(at: transfer.url)
    }

    private static let routePackFolder = FileManager.default.temporaryDirectory.appendingPathComponent("watch-route-packs", isDirectory: true)

    private static let defaultPackCacheDirectory: URL = {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("route-packs", isDirectory: true)
    }()

    private func removeRoutePackFiles() {
        try? FileManager.default.removeItem(at: Self.routePackFolder)
    }

    // MARK: Credential handoff

    private func evaluatePairing() {
        guard let model, !model.watchLink.isPairing else { return }
        let decision = WatchPairingPlan.decide(model.watchPairingFacts)
        guard decision != .none else { return }
        if let last = lastAutoPairAttempt, Date().timeIntervalSince(last) < Self.autoPairCooldown { return }
        lastAutoPairAttempt = Date()
        let replacing = decision == .renew ? model.replaceableWatchId : nil
        Task { _ = await runHandoff(replacing: replacing) }
    }

    /// Runs the three watch endpoints for the watch, then sends the token in a queued message.
    ///
    /// Returns an error text, or `nil` after the message left. The answer of the watch comes later.
    private func runHandoff(replacing: String?) async -> String? {
        guard let model, let api = model.api, let current = model.session, let userId = current.userId else {
            return "Sign in on this iPhone first."
        }
        guard !model.watchLink.isPairing, model.watchLink.pendingHandoff == nil else { return "A pairing is already running." }
        let server = api.baseURL
        let label = model.watchLink.status?.deviceLabel ?? "Apple Watch"
        let startedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
        let watchWasUnpaired = model.watchLink.status?.isUnpairedByRunner ?? true
        model.setWatchPairing(true, message: nil)

        let code: WatchPairingCode
        do {
            code = try await model.authService(server).requestWatchCode(deviceLabel: label)
        } catch {
            return finishPairing("Cannot reach Leveret")
        }
        let claimed: ClaimedWatch
        do {
            claimed = try await api.claimWatch(code: code.code)
        } catch {
            return finishPairing(error.message)
        }
        let poller = model.watchPoller(server)
        var token: String?
        var owner: String?
        for attempt in 0..<5 {
            if case let .claimed(sessionToken, claimedUser) = try? await poller.pollPairing(code) {
                token = sessionToken
                owner = claimedUser
                break
            }
            if attempt < 4 { try? await Task.sleep(for: .seconds(1)) }
        }
        guard model.session?.token == current.token else {
            if model.session?.userId == userId {
                await revoke(claimed.deviceId)
            } else {
                // The present session is of another account, so it cannot revoke the watch session.
                _ = try? await api.revokeSession(id: claimed.deviceId)
            }
            return finishPairing("The pairing did not finish. Try again.")
        }
        guard let token, owner == userId else {
            await revoke(claimed.deviceId)
            return finishPairing("The pairing did not finish. Try again.")
        }
        let wasUnpaired = WatchPairingPlan.isWithdrawn(by: model.watchLink.status, watchWasUnpaired: watchWasUnpaired)
        // A pairing starts without a decline, so a decline tells that the runner ended the pairing during the requests.
        guard !wasUnpaired, !model.watchLink.autoPairDeclined else {
            model.setAutoPairDeclined(true)
            await revoke(claimed.deviceId)
            return finishPairing(wasUnpaired ? Self.unpairedText : "Pairing stopped")
        }
        let pending = PendingWatchHandoff(
            handoffId: UUID().uuidString, deviceId: claimed.deviceId, deviceLabel: claimed.deviceLabel,
            startedAtMs: startedAtMs, expiresAtMs: claimed.expiresAt, replacesDeviceId: replacing,
            watchWasUnpaired: watchWasUnpaired
        )
        let handoff = WatchCredentialHandoff(
            handoffId: pending.handoffId, sessionToken: token, userId: userId, deviceId: claimed.deviceId,
            apiBaseURL: server.absoluteString, expiresAtMs: claimed.expiresAt, startedAtMs: startedAtMs
        )
        guard let payload = WatchLinkEnvelope.encode(.credential(handoff)) else {
            await revoke(claimed.deviceId)
            return finishPairing("The pairing did not finish. Try again.")
        }
        // The pending handoff and the message leave in one main actor turn, so a crash leaves no token behind.
        model.setPendingHandoff(pending)
        session.sendQueued(payload)
        model.setWatchPairing(false, message: "Waiting for Apple Watch")
        return nil
    }

    private static let unpairedText = "Unpaired on Apple Watch"

    /// Stops a handoff whose watch the runner unpaired on the watch. A credential that arrived already gets revoked too.
    private func withdrawHandoff(after status: WatchLinkStatus) async {
        guard let model, let pending = model.watchLink.pendingHandoff,
              WatchPairingPlan.isWithdrawn(by: status, watchWasUnpaired: pending.watchWasUnpaired ?? false)
        else { return }
        model.setAutoPairDeclined(true)
        await end(pending, message: Self.unpairedText)
    }

    /// Stops the handoff that waits, after the runner ended the pairing on this iPhone.
    func withdrawHandoff() {
        guard let model, let pending = model.watchLink.pendingHandoff else { return }
        model.setAutoPairDeclined(true)
        // The phone forgets the handoff before the call returns. Only the revoke waits for the server.
        close(pending, message: nil)
        Task { await model.sendRevokes() }
    }

    /// Ends `pending` without a pairing and revokes its session.
    private func end(_ pending: PendingWatchHandoff, message: String?) async {
        close(pending, message: message)
        await model?.sendRevokes()
    }

    /// Cancels the credential of `pending` and forgets the handoff. The note of the revoke comes first, so a crash
    /// leaves no session behind.
    private func close(_ pending: PendingWatchHandoff, message: String?) {
        cancelCredential(of: pending)
        model?.setWaitsForRevoke(pending.deviceId, true)
        model?.setPendingHandoff(nil)
        model?.setWatchPairing(false, message: message)
    }

    /// Takes up the handoff of the account of a new session: its time limit, the last status and an early answer.
    private func continueHandoff() async {
        guard let model, model.session?.userId != nil || model.mode != .live else { return }
        let result = earlyResult
        earlyResult = nil
        await revokeStaleHandoff()
        if let status = model.watchLink.status { await withdrawHandoff(after: status) }
        if let result { await handleResult(result) }
    }

    /// Removes the credentials of other accounts from the queue. Before the server named the account, they wait.
    private func cancelCredentialsOfOtherAccounts() {
        guard let model, model.session?.userId != nil || model.mode != .live else { return }
        let userId = model.session?.userId
        session.cancelQueued { payload in
            guard case let .credential(handoff) = WatchLinkEnvelope.decode(payload) else { return false }
            return handoff.userId != userId
        }
    }

    /// Removes the credential of `pending` from the queue when it did not leave this iPhone yet.
    private func cancelCredential(of pending: PendingWatchHandoff) {
        session.cancelQueued { payload in
            guard case let .credential(handoff) = WatchLinkEnvelope.decode(payload) else { return false }
            return handoff.handoffId == pending.handoffId
        }
    }

    /// Revokes a watch session on the server. After a failure the phone tries again later.
    private func revoke(_ deviceId: String) async {
        model?.setWaitsForRevoke(deviceId, true)
        await model?.sendRevokes()
    }

    private func finishPairing(_ message: String) -> String {
        model?.setWatchPairing(false, message: message)
        return message
    }

    private func handleResult(_ result: WatchCredentialResult) async {
        guard let model else { return }
        let pending = model.watchLink.pendingHandoff
        if pending == nil, model.mode == .live, model.session?.userId == nil {
            earlyResult = result
            return
        }
        switch WatchPairingPlan.action(for: result, pending: pending) {
        case let .adopt(revokeReplaced):
            guard let pending else { return }
            model.adoptHandedOffWatch(WatchLink(deviceId: pending.deviceId, deviceLabel: pending.deviceLabel, expiresAt: pending.expiresAtMs))
            model.setPendingHandoff(nil)
            model.setWatchPairing(false, message: nil)
            if let old = revokeReplaced, old != pending.deviceId { await revoke(old) }
        case let .revoke(_, reason):
            guard let pending else { return }
            await end(pending, message: reason)
        case .ignore:
            break
        }
    }

    /// Revokes a handoff that got no answer within 15 minutes.
    private func revokeStaleHandoff() async {
        guard let model, let pending = model.watchLink.pendingHandoff,
              WatchPairingPlan.isStale(pending, nowMs: Int64(Date().timeIntervalSince1970 * 1000))
        else { return }
        await end(pending, message: "Apple Watch did not answer. Try again.")
    }

    // MARK: Relay

    private func configureRelay() {
        guard let model else { return }
        let isLive = model.mode == .live
        let server = model.api?.baseURL
        let token = model.session?.token
        var uploader: PhoneRelayEngine.Uploader?
        if isLive, let server, let token {
            uploader = { runId, sha256, data in
                await Self.upload(server: server, token: token, runId: runId, sha256: sha256, data: data)
            }
        }
        relay.configure(isLive: isLive, userId: model.session?.userId, queueRoot: Self.relayQueueRoot(), uploader: uploader)
    }

    /// Sends one relayed recording with the request and the receipt check of the watch.
    private nonisolated static func upload(server: URL, token: String, runId: String, sha256: String, data: Data) async -> RelayUploadResult {
        let service = WatchService(serverURL: server, token: { token })
        do {
            switch try await service.uploadRecording(runId: runId, sha256: sha256, data: data) {
            case let .stored(receiptRunId, receiptSha256, _): return .stored(runId: receiptRunId, sha256: receiptSha256)
            case .conflict: return .conflict
            case let .rejected(message): return .rejected(message: message)
            }
        } catch .unauthorized {
            return .unauthorized
        } catch {
            return .retryableFailure("Upload failed")
        }
    }

    private func retryRelay() async {
        guard model?.mode == .live, !relay.pendingEntries.isEmpty else { return }
        await withBackgroundTime { await self.relay.retryPending() }
    }

    /// The folder of the relay queues, resolved one time per process.
    ///
    /// The recordings hold heart rate, so the folder must be excluded from the backup. When Application
    /// Support cannot be excluded, the queues go to `Library/Caches`, which the system never backs up.
    /// Without a usable folder the relay has no queue: the phone then refuses each file, and the watch keeps it.
    private static func relayQueueRoot() -> URL? { resolvedRelayQueueRoot }

    private static let resolvedRelayQueueRoot: URL? = {
        let manager = FileManager.default
        guard let support = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
              let caches = manager.urls(for: .cachesDirectory, in: .userDomainMask).first
        else { return nil }
        return BackupExcludedFolder.resolve(
            primary: support.appendingPathComponent("relay-queues", isDirectory: true),
            fallback: caches.appendingPathComponent("relay-queues", isDirectory: true)
        )
    }()

    /// Keeps the application running in the background while `work` runs.
    private func withBackgroundTime(_ work: () async -> Void) async {
        let task = BackgroundTask(name: "Leveret watch relay")
        task.begin()
        await work()
        task.end()
    }

    // MARK: Relay progress

    private func progressNote(_ note: RelayProgressNote) {
        guard let model, model.mode == .live else { return }
        if var current = model.relay, current.runId == note.runId {
            guard current.phase == .transferring else { return }
            current.transferFraction = note.fraction
            model.setRelay(current)
            return
        }
        if let current = model.relay, current.phase == .uploading { return }
        clearTask?.cancel()
        model.setRelay(RecordingRelayProgress(
            runId: note.runId,
            title: model.schedule?.runs.first { $0.date == model.today && $0.status == .planned }?.name ?? "Run",
            deviceLabel: model.watchLink.status?.deviceLabel ?? "Apple Watch",
            distanceM: 0,
            durationSec: 0,
            phase: .transferring,
            transferFraction: note.fraction
        ))
    }

    private func offerReceived(_ offer: RecordingRelayOffer) {
        guard let model else { return }
        offers[offer.runId] = offer
        clearTask?.cancel()
        model.setRelay(progress(for: offer, phase: .transferring, fraction: 1))
    }

    private func phaseChanged(runId: String, phase: RecordingRelayProgress.Phase) {
        guard let model else { return }
        let next: RecordingRelayProgress
        if let current = model.relay, current.runId == runId {
            next = current.moved(to: phase)
        } else if let offer = offers[runId] {
            next = progress(for: offer, phase: .transferring, fraction: 1).moved(to: phase)
        } else {
            next = RecordingRelayProgress(
                runId: runId, title: "Run", deviceLabel: model.watchLink.status?.deviceLabel ?? "Apple Watch",
                distanceM: 0, durationSec: 0, phase: .transferring, transferFraction: 1
            ).moved(to: phase)
        }
        clearTask?.cancel()
        model.setRelay(next)
        guard phase == .stored || phase == .failed else { return }
        clearTask = Task { [weak model] in
            try? await Task.sleep(for: Self.relayHold)
            guard !Task.isCancelled, let model, model.relay?.runId == runId, model.relay?.phase == phase else { return }
            model.setRelay(nil)
        }
    }

    private func progress(for offer: RecordingRelayOffer, phase: RecordingRelayProgress.Phase, fraction: Double) -> RecordingRelayProgress {
        RecordingRelayProgress(
            runId: offer.runId, title: offer.title, deviceLabel: offer.deviceLabel, distanceM: offer.distanceM,
            durationSec: offer.durationSec, phase: phase, transferFraction: fraction
        )
    }
}
