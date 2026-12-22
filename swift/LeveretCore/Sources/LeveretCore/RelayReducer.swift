import Foundation

/// The result of `PUT /runs/:runId/recording` for a relayed recording.
public enum RelayUploadResult: Hashable, Sendable {
    /// The server stored the recording, now or before, and gave this receipt.
    case stored(runId: String, sha256: String)
    /// The server has another recording for this run.
    case conflict
    /// The server refused the recording as invalid.
    case rejected(message: String)
    /// The network or the server failed. A retry can help.
    case retryableFailure(String)
    /// The session of the phone is not valid.
    case unauthorized
}

/// The result of the copy of a received file into the relay queue of the phone.
public enum RelayEnqueueResult: Hashable, Sendable {
    case queued
    /// The bytes do not have the SHA-256 of the offer.
    case hashMismatch
    /// The relay queue holds other bytes for this run.
    case conflict
    /// A file operation failed.
    case failed(String)
}

/// The facts of the phone for the relay decisions.
public struct PhoneRelayContext: Hashable, Sendable {
    /// `true` when the phone shows the account of a server, not the demo.
    public var isLive: Bool
    /// The account of the phone session, or `nil` when the phone does not know it.
    public var userId: String?
    /// The runs whose upload runs now.
    public var uploadsInFlight: Set<String>

    public init(isLive: Bool, userId: String?, uploadsInFlight: Set<String> = []) {
        self.isLive = isLive
        self.userId = userId
        self.uploadsInFlight = uploadsInFlight
    }
}

/// One event of the relay on the phone.
public enum PhoneRelayEvent: Hashable, Sendable {
    /// The watch sent a file with this offer.
    case fileReceived(RecordingRelayOffer)
    /// The copy of the file into the relay queue finished.
    case enqueueFinished(RecordingRelayOffer, RelayEnqueueResult)
    /// The upload of a queued recording finished.
    case uploadFinished(runId: String, sha256: String, result: RelayUploadResult)
    /// The queue removed the entry after a receipt (`matched`), or kept it because the receipt is for other bytes.
    case acknowledged(runId: String, sha256: String, matched: Bool)
}

/// One step that the phone takes for a relay event.
public enum PhoneRelayAction: Hashable, Sendable {
    /// Send the receipt to the watch as a queued message.
    case sendReceipt(RecordingRelayReceipt)
    /// Remove the received file.
    case deleteFile
    /// Copy the received file into the relay queue of the account.
    case enqueue
    case startUpload(runId: String, sha256: String)
    /// Remove the entry from the relay queue only when the receipt names the same run and SHA-256.
    case acknowledge(runId: String, sha256: String, receiptRunId: String, receiptSha256: String)
    /// Remove the entry from the relay queue: a retry does not help.
    case removeEntry(runId: String, sha256: String)
    case setPhase(runId: String, phase: RecordingRelayProgress.Phase)
    /// Refresh the account documents, so the new run shows.
    case refresh
    /// Open the sign-in screen. The entry stays in the relay queue.
    case openSignIn
}

/// The decisions of the phone for a recording that the watch relays: events in, actions out.
///
/// The phone uploads a relayed recording with the same request and the same receipt check as the watch.
/// It never uploads a recording of another account, and it removes its copy only after a receipt for
/// the same run and SHA-256.
public enum PhoneRelayReducer {
    public static func reduce(_ event: PhoneRelayEvent, context: PhoneRelayContext) -> [PhoneRelayAction] {
        switch event {
        case let .fileReceived(offer):
            guard context.isLive, let userId = context.userId, !userId.isEmpty, offer.ownerId == userId else {
                return [.sendReceipt(receipt(offer, .accountMismatch)), .deleteFile]
            }
            return [.enqueue]

        case let .enqueueFinished(offer, result):
            switch result {
            case .queued:
                if context.uploadsInFlight.contains(offer.runId) { return [.deleteFile] }
                return [
                    .deleteFile,
                    .setPhase(runId: offer.runId, phase: .uploading),
                    .startUpload(runId: offer.runId, sha256: offer.sha256),
                ]
            case .hashMismatch:
                return [.deleteFile, .sendReceipt(receipt(offer, .hashMismatch)), .setPhase(runId: offer.runId, phase: .failed)]
            case .conflict:
                return [.deleteFile, .sendReceipt(receipt(offer, .conflict)), .setPhase(runId: offer.runId, phase: .failed)]
            case .failed:
                return [.deleteFile, .setPhase(runId: offer.runId, phase: .failed)]
            }

        case let .uploadFinished(runId, sha256, result):
            switch result {
            case let .stored(receiptRunId, receiptSha256):
                return [.acknowledge(runId: runId, sha256: sha256, receiptRunId: receiptRunId, receiptSha256: receiptSha256)]
            case .conflict:
                return [
                    .sendReceipt(RecordingRelayReceipt(runId: runId, sha256: sha256, outcome: .conflict)),
                    .removeEntry(runId: runId, sha256: sha256),
                    .setPhase(runId: runId, phase: .failed),
                ]
            case let .rejected(message):
                return [
                    .sendReceipt(RecordingRelayReceipt(runId: runId, sha256: sha256, outcome: .rejected(message: message))),
                    .removeEntry(runId: runId, sha256: sha256),
                    .setPhase(runId: runId, phase: .failed),
                ]
            case .retryableFailure:
                return [.setPhase(runId: runId, phase: .failed)]
            case .unauthorized:
                return [.setPhase(runId: runId, phase: .failed), .openSignIn]
            }

        case let .acknowledged(runId, sha256, matched):
            guard matched else { return [.setPhase(runId: runId, phase: .failed)] }
            return [
                .sendReceipt(RecordingRelayReceipt(runId: runId, sha256: sha256, outcome: .stored)),
                .setPhase(runId: runId, phase: .stored),
                .refresh,
            ]
        }
    }

    private static func receipt(_ offer: RecordingRelayOffer, _ outcome: RecordingRelayReceipt.Outcome) -> RecordingRelayReceipt {
        RecordingRelayReceipt(runId: offer.runId, sha256: offer.sha256, outcome: outcome)
    }
}
