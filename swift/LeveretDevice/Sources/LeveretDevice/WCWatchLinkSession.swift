#if canImport(WatchConnectivity) && !os(macOS)
import Foundation
import LeveretCore
@preconcurrency import WatchConnectivity

/// The WatchConnectivity session of the default `WCSession`.
///
/// The delegate functions are `nonisolated` and only yield to the event stream. A received file moves to
/// `tmp/watchlink-inbox/` before the delegate function returns, because the system deletes the original
/// after the return.
@MainActor
public final class WCWatchLinkSession: NSObject, WatchLinkSession {
    /// The metadata key of the run identifier of a file transfer.
    nonisolated static let runIdKey = "runId"

    public let events: AsyncStream<WatchLinkEvent>
    private let continuation: AsyncStream<WatchLinkEvent>.Continuation
    private let session: WCSession?
    private var transfers: [String: WCSessionFileTransfer] = [:]
    private var progressTasks: [String: Task<Void, Never>] = [:]

    /// `nil` when the device has no WatchConnectivity, for example an iPad.
    public override init() {
        session = WCSession.isSupported() ? WCSession.default : nil
        (events, continuation) = AsyncStream.makeStream(of: WatchLinkEvent.self)
        super.init()
    }

    public var state: WatchLinkState {
        guard let session else { return .inactive }
        return Self.state(of: session)
    }

    public func activate() {
        guard let session else { return }
        session.delegate = self
        session.activate()
    }

    public func updateContext(_ payload: Data) throws(WatchLinkError) {
        guard let session, session.activationState == .activated else { throw .notActivated }
        do {
            try session.updateApplicationContext([WatchLinkEnvelope.payloadKey: payload])
        } catch {
            throw .failed(error.localizedDescription)
        }
    }

    public func sendQueued(_ payload: Data) {
        guard let session, session.activationState == .activated else { return }
        session.transferUserInfo([WatchLinkEnvelope.payloadKey: payload])
    }

    public func cancelQueued(where matches: (Data) -> Bool) {
        for transfer in session?.outstandingUserInfoTransfers ?? [] where Self.payload(transfer.userInfo).map(matches) == true {
            transfer.cancel()
        }
    }

    public func sendLive(_ payload: Data) async throws(WatchLinkError) {
        guard let session, session.activationState == .activated else { throw .notActivated }
        guard session.isReachable else { throw .notReachable }
        let failure: String? = await withCheckedContinuation { continuation in
            session.sendMessageData(
                payload,
                replyHandler: { _ in continuation.resume(returning: nil) },
                errorHandler: { error in continuation.resume(returning: error.localizedDescription) }
            )
        }
        if let failure { throw .failed(failure) }
    }

    public func transferFile(at url: URL, runId: String, metadata: Data) {
        guard let session, session.activationState == .activated else {
            continuation.yield(.transferFinished(runId: runId, error: "The watch link is not active."))
            return
        }
        transfers[runId]?.cancel()
        let transfer = session.transferFile(url, metadata: [WatchLinkEnvelope.payloadKey: metadata, Self.runIdKey: runId])
        transfers[runId] = transfer
        progressTasks[runId]?.cancel()
        progressTasks[runId] = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, let transfer = self.transfers[runId], transfer.isTransferring else { return }
                self.continuation.yield(.transferProgress(runId: runId, fraction: transfer.progress.fractionCompleted))
            }
        }
    }

    public func cancelTransfer(runId: String) {
        transfers.removeValue(forKey: runId)?.cancel()
        progressTasks.removeValue(forKey: runId)?.cancel()
    }

    private func finishTransfer(runId: String) {
        transfers[runId] = nil
        progressTasks.removeValue(forKey: runId)?.cancel()
    }

    nonisolated static func state(of session: WCSession) -> WatchLinkState {
        #if os(iOS)
        let counterpart = session.isPaired && session.isWatchAppInstalled
        #else
        let counterpart = true
        #endif
        return WatchLinkState(
            isActivated: session.activationState == .activated,
            hasCounterpart: counterpart,
            isReachable: session.isReachable
        )
    }

    nonisolated static func payload(_ dictionary: [String: Any]) -> Data? {
        dictionary[WatchLinkEnvelope.payloadKey] as? Data
    }

    /// The folder for received files, created when it does not exist.
    nonisolated static func inboxFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("watchlink-inbox", isDirectory: true)
    }
}

extension WCWatchLinkSession: WCSessionDelegate {
    public nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {
        continuation.yield(.stateChanged(Self.state(of: session)))
        if let context = Self.payload(session.receivedApplicationContext) {
            continuation.yield(.context(context))
        }
    }

    public nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        continuation.yield(.stateChanged(Self.state(of: session)))
    }

    #if os(iOS)
    public nonisolated func sessionDidBecomeInactive(_ session: WCSession) {
        continuation.yield(.stateChanged(Self.state(of: session)))
    }

    public nonisolated func sessionDidDeactivate(_ session: WCSession) {
        continuation.yield(.stateChanged(Self.state(of: session)))
        session.activate()
    }

    public nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        continuation.yield(.stateChanged(Self.state(of: session)))
    }
    #endif

    public nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        if let data = Self.payload(applicationContext) { continuation.yield(.context(data)) }
    }

    public nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        if let data = Self.payload(userInfo) { continuation.yield(.queued(data)) }
    }

    public nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
        continuation.yield(.message(messageData))
    }

    public nonisolated func session(
        _ session: WCSession,
        didReceiveMessageData messageData: Data,
        replyHandler: @escaping (Data) -> Void
    ) {
        continuation.yield(.message(messageData))
        replyHandler(Data())
    }

    public nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let metadata = file.metadata, let data = Self.payload(metadata) else { return }
        let folder = Self.inboxFolder()
        let target = folder.appendingPathComponent("\(UUID().uuidString)-\(file.fileURL.lastPathComponent)")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: file.fileURL, to: target)
        } catch {
            return
        }
        continuation.yield(.file(target, metadata: data))
    }

    public nonisolated func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: (any Error)?) {
        guard let runId = fileTransfer.file.metadata?[Self.runIdKey] as? String else { return }
        let message = error?.localizedDescription
        continuation.yield(.transferFinished(runId: runId, error: message))
        Task { @MainActor [weak self] in self?.finishTransfer(runId: runId) }
    }
}
#endif
