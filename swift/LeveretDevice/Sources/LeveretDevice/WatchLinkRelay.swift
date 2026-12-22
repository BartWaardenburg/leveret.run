import Foundation
import LeveretCore

/// The phone side of the recording relay: it uploads the recordings that the watch sends.
///
/// The engine runs the actions of `PhoneRelayReducer`. It uses the same `UploadQueue` type and the same
/// receipt check as the watch: a recording leaves the relay queue only after a receipt for the same run
/// and SHA-256. A recording of another account never reaches the uploader.
@MainActor
public final class PhoneRelayEngine {
    /// Sends one recording with `PUT /runs/:runId/recording`.
    public typealias Uploader = @Sendable (_ runId: String, _ sha256: String, _ data: Data) async -> RelayUploadResult

    private let session: any WatchLinkSession
    private var queue: UploadQueue?
    private var userId: String?
    private var isLive = false
    private var uploader: Uploader?

    /// The runs whose upload runs now.
    public private(set) var uploadsInFlight: Set<String> = []

    /// Runs when a file of the account enters the relay queue.
    public var offerReceived: (RecordingRelayOffer) -> Void = { _ in }
    /// Runs at each phase change of a relayed run.
    public var phaseChanged: (_ runId: String, _ phase: RecordingRelayProgress.Phase) -> Void = { _, _ in }
    /// Runs after a stored receipt, so the new run shows.
    public var refreshRequested: () -> Void = {}
    /// Runs when the server refused the session of the phone.
    public var signInRequested: () -> Void = {}

    public init(session: any WatchLinkSession) {
        self.session = session
    }

    /// Sets the account of the phone. In the demo, or without a known account, `userId` is `nil` and the
    /// engine refuses each file with `accountMismatch`.
    ///
    /// - Parameters:
    ///   - queueRoot: the folder that holds one relay queue per account.
    public func configure(isLive: Bool, userId: String?, queueRoot: URL?, uploader: Uploader?) {
        self.isLive = isLive
        self.userId = userId
        self.uploader = uploader
        if isLive, let userId, !userId.isEmpty, let queueRoot {
            queue = try? UploadQueue.forOwner(userId, root: queueRoot)
        } else {
            queue = nil
        }
    }

    /// The recordings in the relay queue of the account.
    public var pendingEntries: [UploadQueueEntry] {
        (try? queue?.pending()) ?? []
    }

    /// Handles a received file and its metadata. The engine removes the file in each case.
    public func handleFile(at url: URL, metadata: Data) async {
        guard let offer = RecordingRelayOffer.decode(metadata) else {
            try? FileManager.default.removeItem(at: url)
            return
        }
        await dispatch(.fileReceived(offer), offer: offer, file: url, queue: queue)
    }

    /// Uploads each recording of the relay queue that has no upload in flight.
    public func retryPending() async {
        guard let queue, uploader != nil else { return }
        for entry in (try? queue.pending()) ?? [] where !uploadsInFlight.contains(entry.runId) {
            phaseChanged(entry.runId, .uploading)
            await perform(.startUpload(runId: entry.runId, sha256: entry.sha256), offer: nil, file: nil, queue: queue)
        }
    }

    private var context: PhoneRelayContext {
        PhoneRelayContext(isLive: isLive, userId: userId, uploadsInFlight: uploadsInFlight)
    }

    private func dispatch(_ event: PhoneRelayEvent, offer: RecordingRelayOffer?, file: URL?, queue: UploadQueue?) async {
        for action in PhoneRelayReducer.reduce(event, context: context) {
            await perform(action, offer: offer, file: file, queue: queue)
        }
    }

    private func perform(_ action: PhoneRelayAction, offer: RecordingRelayOffer?, file: URL?, queue: UploadQueue?) async {
        switch action {
        case .enqueue:
            guard let offer else { return }
            offerReceived(offer)
            let result = enqueue(offer, file: file, queue: queue)
            await dispatch(.enqueueFinished(offer, result), offer: offer, file: file, queue: queue)

        case .deleteFile:
            if let file { try? FileManager.default.removeItem(at: file) }

        case let .startUpload(runId, sha256):
            guard let queue, let uploader, !uploadsInFlight.contains(runId) else { return }
            let data: Data
            do {
                data = try queue.recording(runId: runId)
            } catch {
                phaseChanged(runId, .failed)
                return
            }
            uploadsInFlight.insert(runId)
            let result = await uploader(runId, sha256, data)
            uploadsInFlight.remove(runId)
            await dispatch(.uploadFinished(runId: runId, sha256: sha256, result: result), offer: offer, file: nil, queue: queue)

        case let .acknowledge(runId, sha256, receiptRunId, receiptSha256):
            let matched: Bool
            if let entry = (try? queue?.pending())?.first(where: { $0.runId == runId && $0.sha256 == sha256 }) {
                matched = (try? queue?.acknowledge(entry, receiptRunId: receiptRunId, receiptSha256: receiptSha256)) == true
            } else {
                // Another upload of the same bytes removed the entry already.
                matched = receiptRunId == runId && receiptSha256 == sha256
            }
            await dispatch(.acknowledged(runId: runId, sha256: sha256, matched: matched), offer: offer, file: nil, queue: queue)

        case let .removeEntry(runId, sha256):
            try? queue?.acknowledge(runId: runId, sha256: sha256)

        case let .sendReceipt(receipt):
            if let payload = WatchLinkEnvelope.encode(.relayReceipt(receipt)) { session.sendQueued(payload) }

        case let .setPhase(runId, phase):
            phaseChanged(runId, phase)

        case .refresh:
            refreshRequested()

        case .openSignIn:
            signInRequested()
        }
    }

    private func enqueue(_ offer: RecordingRelayOffer, file: URL?, queue: UploadQueue?) -> RelayEnqueueResult {
        guard let queue else { return .failed("No relay queue") }
        guard let file, let data = try? Data(contentsOf: file) else { return .failed("File not readable") }
        do {
            try queue.enqueue(runId: offer.runId, sha256: offer.sha256, recording: data)
            return .queued
        } catch {
            switch error {
            case .hashMismatch, .invalidSha256: return .hashMismatch
            case .conflict: return .conflict
            default: return .failed("Relay queue write failed")
            }
        }
    }
}

/// The watch side of the recording relay: it offers queued recordings to the phone.
///
/// The direct upload stays the first path. The engine offers a recording when `WatchRelayPolicy` says so,
/// records the offer in the ledger of the queue, and removes a recording only after a stored receipt for
/// the same run and SHA-256.
@MainActor
public final class WatchRelayEngine {
    private let session: any WatchLinkSession
    private let relayFolder: URL
    private let now: () -> Int64
    private var queue: UploadQueue?
    private var ownerId: String?
    private var ledger = RelayLedger()
    private var lastNoteMs: [String: Int64] = [:]

    /// The name of this watch for the offer.
    public var deviceLabel: String
    /// The names of the prepared runs on the watch, by prepared run identifier.
    public var titles: [String: String] = [:]
    /// The copies of the recordings that move to the phone now, by run.
    public private(set) var activeTransfers: [String: URL] = [:]
    /// Runs after each receipt: `true` when the queue removed the recording.
    public var receiptApplied: (_ receipt: RecordingRelayReceipt, _ removed: Bool) -> Void = { _, _ in }

    /// - Parameters:
    ///   - relayFolder: the folder for the copies of the recordings during a transfer, for example `tmp/relay`.
    public init(
        session: any WatchLinkSession,
        relayFolder: URL,
        deviceLabel: String,
        now: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.session = session
        self.relayFolder = relayFolder
        self.deviceLabel = deviceLabel
        self.now = now
    }

    /// Sets the paired account and its queue. `nil` stops each transfer.
    public func setOwner(_ ownerId: String?, queue: UploadQueue?) {
        guard ownerId != self.ownerId || queue?.directory != self.queue?.directory else { return }
        for runId in activeTransfers.keys { cancel(runId) }
        self.ownerId = ownerId
        self.queue = queue
        ledger = queue.map { RelayLedger.load(from: $0.directory) } ?? RelayLedger()
    }

    /// Offers each due recording to the phone, and cancels the transfers of recordings that left the queue.
    ///
    /// - Parameters:
    ///   - direct: the state of the direct upload of each run.
    /// - Returns: the runs that this call offered.
    @discardableResult
    public func offerDue(direct: [String: DirectUploadState], isPaired: Bool) -> [String] {
        guard let queue, let ownerId else { return [] }
        let pending = (try? queue.pending()) ?? []
        let queued = Set(pending.map(\.runId))
        for runId in WatchRelayPolicy.transfersToCancel(active: Set(activeTransfers.keys), queued: queued) {
            cancel(runId)
        }
        ledger.prune(keeping: queued)
        let state = session.state
        let candidates = pending
            .filter { activeTransfers[$0.runId] == nil }
            .map { RelayCandidate(entry: $0, queuedAtMs: queue.queuedAtMs(of: $0), direct: direct[$0.runId] ?? .waiting) }
        let due = WatchRelayPolicy.offers(
            candidates, isPaired: isPaired, hasCounterpart: state.isActivated && state.hasCounterpart, ledger: ledger, nowMs: now()
        )
        var offered: [String] = []
        for entry in due {
            guard let data = try? queue.recording(runId: entry.runId),
                  let offer = RelayOfferBuilder.offer(entry: entry, recording: data, ownerId: ownerId, deviceLabel: deviceLabel, titles: titles),
                  let metadata = offer.encoded()
            else { continue }
            let copy = relayFolder.appendingPathComponent("\(entry.runId).lvrr")
            do {
                try FileManager.default.createDirectory(at: relayFolder, withIntermediateDirectories: true)
                try data.write(to: copy, options: .atomic)
            } catch {
                continue
            }
            activeTransfers[entry.runId] = copy
            ledger.recordOffer(runId: entry.runId, sha256: entry.sha256, nowMs: now())
            session.transferFile(at: copy, runId: entry.runId, metadata: metadata)
            offered.append(entry.runId)
        }
        ledger.save(to: queue.directory)
        return offered
    }

    /// Sends a progress note while the phone is reachable, at most one time per 2 seconds.
    public func transferProgress(runId: String, fraction: Double) async {
        guard activeTransfers[runId] != nil, session.state.isReachable else { return }
        let time = now()
        guard WatchRelayPolicy.isProgressDue(lastNoteMs: lastNoteMs[runId], nowMs: time) else { return }
        lastNoteMs[runId] = time
        guard let payload = WatchLinkEnvelope.encode(.relayProgress(RelayProgressNote(runId: runId, fraction: fraction))) else { return }
        try? await session.sendLive(payload)
    }

    /// Removes the copy of a finished transfer. A failed transfer can go again at the next pass.
    public func transferFinished(runId: String, error: String?) {
        removeCopy(runId)
        lastNoteMs[runId] = nil
        guard error != nil, let queue else { return }
        ledger.entries.removeAll { $0.runId == runId }
        ledger.save(to: queue.directory)
    }

    /// Applies a receipt of the phone. Only a stored receipt for the same run and SHA-256 removes the recording.
    @discardableResult
    public func handleReceipt(_ receipt: RecordingRelayReceipt) -> Bool {
        guard let queue else { return false }
        var removed = false
        if receipt.outcome == .stored,
           let entry = (try? queue.pending())?.first(where: { $0.runId == receipt.runId }) {
            removed = (try? queue.acknowledge(entry, receiptRunId: receipt.runId, receiptSha256: receipt.sha256)) == true
        }
        if removed {
            cancel(receipt.runId)
            ledger.entries.removeAll { $0.runId == receipt.runId }
            ledger.save(to: queue.directory)
        }
        receiptApplied(receipt, removed)
        return removed
    }

    private func cancel(_ runId: String) {
        guard activeTransfers[runId] != nil else { return }
        session.cancelTransfer(runId: runId)
        removeCopy(runId)
    }

    private func removeCopy(_ runId: String) {
        if let copy = activeTransfers.removeValue(forKey: runId) {
            try? FileManager.default.removeItem(at: copy)
        }
    }
}
