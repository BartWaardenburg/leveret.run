import Foundation
import LeveretCore
import LeveretDevice
import WatchKit

/// The link of the watch to its iPhone over WatchConnectivity.
///
/// The watch sends its status as the application context: the pairing, the cached prepared runs and the
/// upload queue. It takes the context of the iPhone (prepared runs and account settings), a credential
/// handoff, the route files, and the receipts of relayed recordings. A queued recording goes to the iPhone when its
/// direct upload failed or waited 30 seconds.
@MainActor
final class WatchPhoneLink {
    private let session = WCWatchLinkSession()
    private let relay: WatchRelayEngine
    private let deviceLabel: String
    private weak var model: WatchModel?
    private weak var settings: WatchSettingsStore?
    private var eventTask: Task<Void, Never>?
    private var relayTask: Task<Void, Never>?
    /// The last status that went to the iPhone, without its time.
    private var lastStatus: WatchLinkStatus?

    /// The interval of the relay check while the application runs.
    private static let relayCheckInterval: Duration = .seconds(10)

    init() {
        deviceLabel = WKInterfaceDevice.current().name
        relay = WatchRelayEngine(session: session, relayFolder: WatchFiles.relayFolder(), deviceLabel: deviceLabel)
    }

    /// Connects the link to the model and the settings, and activates the session. Later calls do nothing.
    func start(model: WatchModel, settings: WatchSettingsStore) {
        guard eventTask == nil else { return }
        self.model = model
        self.settings = settings
        model.linkStateDidChange = { [weak self] in self?.modelChanged() }
        model.documentAccepted = { [weak settings] in settings?.applyDocument($0) }
        relay.receiptApplied = { [weak model] receipt, removed in model?.relayReceipt(receipt, removed: removed) }
        session.activate()
        let events = session.events
        eventTask = Task { [weak self] in
            for await event in events {
                await self?.handle(event)
            }
        }
        relayTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.relayCheckInterval)
                self?.offerDueRecordings()
            }
        }
        modelChanged()
    }

    private func handle(_ event: WatchLinkEvent) async {
        switch event {
        case .stateChanged:
            lastStatus = nil
            sendStatus()
            offerDueRecordings()
        case let .context(data):
            if case let .context(context) = await Self.decode(data) { await apply(context) }
        case let .queued(data):
            switch await Self.decode(data) {
            case let .credential(handoff): adopt(handoff)
            case let .relayReceipt(receipt): relay.handleReceipt(receipt)
            default: break
            }
        case .message:
            break
        case let .file(url, metadata):
            if WatchRoutePackFile.decode(metadata) != nil {
                await model?.receiveRoutePack(at: url, metadata: metadata)
            } else {
                await model?.receiveRoute(at: url, metadata: metadata)
            }
        case let .transferProgress(runId, fraction):
            await relay.transferProgress(runId: runId, fraction: fraction)
        case let .transferFinished(runId, error):
            relay.transferFinished(runId: runId, error: error)
        }
    }

    /// Applies the context of the iPhone when it is for the account of the watch token.
    ///
    /// When the iPhone left that account, the watch removes the prepared runs, the routes and the account settings.
    private func apply(_ context: WatchLinkContext) async {
        guard let model else { return }
        switch model.receivePhoneAccount(context.accountId) {
        case .apply:
            settings?.applyAccount(context.settings, generatedAtMs: context.generatedAtMs)
            if let json = context.preparedRunSetJSON ?? context.preparedRunsJSON {
                await model.applyPreparedRuns(json, generatedAtMs: context.generatedAtMs)
            }
        case .removePlan:
            settings?.clearAccount()
        case .ignore:
            return
        }
        sendStatus()
    }

    /// Decodes a message away from the main actor, because a context can hold a week of runs.
    @concurrent private static func decode(_ data: Data) async -> WatchLinkMessage? {
        WatchLinkEnvelope.decode(data)
    }

    /// Checks and stores a credential, and answers the iPhone with the outcome.
    private func adopt(_ handoff: WatchCredentialHandoff) {
        guard let model else { return }
        let outcome = model.adopt(handoff)
        let result = WatchCredentialResult(handoffId: handoff.handoffId, outcome: outcome)
        if let payload = WatchLinkEnvelope.encode(.credentialResult(result)) { session.sendQueued(payload) }
    }

    private func modelChanged() {
        guard let model, model.pairing != .keychainLocked else { return }
        relay.setOwner(model.ownerId, queue: model.queue)
        relay.titles = model.preparedRunTitles
        settings?.follow(owner: model.ownerId)
        sendStatus()
    }

    private func offerDueRecordings() {
        guard let model, model.pairing != .keychainLocked else { return }
        relay.setOwner(model.ownerId, queue: model.queue)
        let offered = relay.offerDue(direct: model.directUploadStates, isPaired: model.isPaired)
        model.markRelayed(offered)
    }

    /// Sends the status as the application context when it changed.
    private func sendStatus() {
        guard let model, model.pairing != .keychainLocked, session.state.isActivated else { return }
        let status = model.linkStatus(deviceLabel: deviceLabel, appliedSettingsSeq: settings?.account?.changeSeq)
        var comparable = status
        comparable.generatedAtMs = 0
        guard comparable != lastStatus, let payload = WatchLinkEnvelope.encode(.status(status)) else { return }
        do {
            try session.updateContext(payload)
            lastStatus = comparable
        } catch {
            lastStatus = nil
        }
    }
}
