import Foundation

/// The account settings that the phone gives the watch.
///
/// `powerDisplay` is the raw value of the API, for example `watts` or `percent_cp`.
public struct WatchAccountSettings: Codable, Hashable, Sendable {
    /// The `changeSeq` of the settings on the server. The watch applies one value of it one time.
    public var changeSeq: Int
    public var distanceUnit: DistanceUnitChoice
    public var powerDisplay: String
    public var powerSmoothingSec: Double
    public var autoPauseEasy: Bool
    /// The critical power in use on the phone, in watts.
    public var cpWatts: Double?

    public init(
        changeSeq: Int, distanceUnit: DistanceUnitChoice, powerDisplay: String, powerSmoothingSec: Double,
        autoPauseEasy: Bool, cpWatts: Double?
    ) {
        self.changeSeq = changeSeq
        self.distanceUnit = distanceUnit
        self.powerDisplay = powerDisplay
        self.powerSmoothingSec = powerSmoothingSec
        self.autoPauseEasy = autoPauseEasy
        self.cpWatts = cpWatts
    }
}

/// The application context of the phone: the prepared runs and the settings of the signed-in account.
///
/// The context holds no token. The system keeps the last context on disk and gives it again.
public struct WatchLinkContext: Codable, Hashable, Sendable {
    /// The account of the phone. The watch applies the context only when its token owner is this account.
    public var accountId: String
    public var generatedAtMs: Int64
    /// The body of `GET /runs/next` as the server sent it, or `nil` when the phone has none.
    /// The phone fills it for a watch build that does not read `preparedRunSetJSON`.
    public var preparedRunsJSON: Data?
    /// The body of `GET /prepared-runs` with an empty `routes` array, or `nil` when the phone has none.
    /// Each route goes to the watch as a file with `WatchRouteFile` metadata.
    public var preparedRunSetJSON: Data?
    public var settings: WatchAccountSettings

    public init(
        accountId: String, generatedAtMs: Int64, preparedRunsJSON: Data?, preparedRunSetJSON: Data? = nil,
        settings: WatchAccountSettings
    ) {
        self.accountId = accountId
        self.generatedAtMs = generatedAtMs
        self.preparedRunsJSON = preparedRunsJSON
        self.preparedRunSetJSON = preparedRunSetJSON
        self.settings = settings
    }

    /// Returns a copy whose envelope fits in `maxBytes`.
    ///
    /// The copy loses `preparedRunsJSON` before any run of `preparedRunSetJSON`, because a watch build that
    /// reads version 2 needs no version 1. Then the last document loses runs from the end, and then the
    /// document itself. When even that copy is too large, the result is `nil`.
    public func fitted(maxBytes: Int) -> WatchLinkContext? {
        var copy = self
        if preparedRunSetJSON != nil, Self.size(copy) > maxBytes { copy.preparedRunsJSON = nil }
        if Self.size(copy) <= maxBytes { return copy }
        let document = preparedRunSetJSON == nil ? \WatchLinkContext.preparedRunsJSON : \.preparedRunSetJSON
        if let runs = RunDocument(copy[keyPath: document]) {
            for count in stride(from: runs.count - 1, through: 0, by: -1) {
                copy[keyPath: document] = runs.prefix(count)
                if Self.size(copy) <= maxBytes { return copy }
            }
        }
        copy[keyPath: document] = nil
        return Self.size(copy) <= maxBytes ? copy : nil
    }

    /// A JSON document with a `runs` array.
    private struct RunDocument {
        private let document: [String: Any]
        private let runs: [Any]

        init?(_ data: Data?) {
            guard let data,
                  let document = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let runs = document["runs"] as? [Any]
            else { return nil }
            self.document = document
            self.runs = runs
        }

        var count: Int { runs.count }

        /// The JSON of the document with its first `count` runs.
        func prefix(_ count: Int) -> Data? {
            var copy = document
            copy["runs"] = Array(runs.prefix(count))
            return try? JSONSerialization.data(withJSONObject: copy, options: [.sortedKeys])
        }
    }

    private static func size(_ context: WatchLinkContext) -> Int {
        WatchLinkEnvelope(message: .context(context)).encoded()?.count ?? Int.max
    }
}

/// The watch credential that the phone hands to its own watch.
///
/// The phone sends it only as a queued message, never in the application context.
public struct WatchCredentialHandoff: Codable, Hashable, Sendable {
    public var handoffId: String
    /// The watch-scoped bearer token.
    public var sessionToken: String
    public var userId: String
    /// The device identifier of the watch session on the server.
    public var deviceId: String
    /// The API address of the phone, as text.
    public var apiBaseURL: String
    public var expiresAtMs: Int64
    /// The start of the handoff on the phone, or `nil` from an older build. A watch that the runner unpaired after
    /// this time can refuse the credential.
    public var startedAtMs: Int64?

    public init(
        handoffId: String, sessionToken: String, userId: String, deviceId: String, apiBaseURL: String, expiresAtMs: Int64,
        startedAtMs: Int64? = nil
    ) {
        self.handoffId = handoffId
        self.sessionToken = sessionToken
        self.userId = userId
        self.deviceId = deviceId
        self.apiBaseURL = apiBaseURL
        self.expiresAtMs = expiresAtMs
        self.startedAtMs = startedAtMs
    }
}

/// The answer of the watch to a credential handoff.
public struct WatchCredentialResult: Codable, Hashable, Sendable {
    public enum Outcome: String, Codable, Hashable, Sendable {
        /// The watch stored the credential.
        case accepted
        /// The address of the credential is not the address of the watch build.
        case serverMismatch
        /// The watch is paired with another account.
        case ownerMismatch
        /// The credential expired before it arrived.
        case expired
        /// The runner unpaired the watch after the start of the pairing.
        case unpaired
        /// The Keychain of the watch refused the credential.
        case keychainFailed

        /// A short reason for the pairing screen of the phone.
        public var message: String {
            switch self {
            case .accepted: "Paired"
            case .serverMismatch: "The watch uses another server."
            case .ownerMismatch: "The watch is paired with another account."
            case .expired: "The pairing expired before it reached the watch."
            case .unpaired: "Unpaired on Apple Watch"
            case .keychainFailed: "The watch could not store the pairing."
            }
        }
    }

    public var handoffId: String
    public var outcome: Outcome

    public init(handoffId: String, outcome: Outcome) {
        self.handoffId = handoffId
        self.outcome = outcome
    }
}

/// The application context of the watch: its pairing, its cache and its upload queue.
public struct WatchLinkStatus: Codable, Hashable, Sendable {
    /// The account of the watch token, or `nil` without a pairing.
    public var ownerId: String?
    /// `true` when the watch has no pairing and can take a credential from the phone.
    public var needsCredential: Bool
    /// The identifiers of the prepared runs in the cache of the watch.
    public var heldRunIds: [String]
    /// The time of the prepared run cache in milliseconds since 1970, or `nil` without a cache.
    public var heldGeneratedAtMs: Int64?
    /// The number of recordings in the upload queue of the paired account.
    public var pendingUploads: Int
    /// The last settings `changeSeq` that the watch applied, or `nil`.
    public var appliedSettingsSeq: Int?
    /// The name of the watch, for example `Apple Watch Ultra`.
    public var deviceLabel: String
    public var generatedAtMs: Int64
    /// The hashes of the route files on the watch, or `nil` from a build without routes.
    public var routeHashes: [String]?
    /// The hashes of the route packs on the watch, or `nil` from a build without route packs.
    public var routePackHashes: [String]?
    /// The identifiers of the runs of the `GET /prepared-runs` document on the watch, or `nil` from a build
    /// that reads only `GET /runs/next`.
    public var preparedRunSetIds: [String]?

    public init(
        ownerId: String?, needsCredential: Bool, heldRunIds: [String], heldGeneratedAtMs: Int64?, pendingUploads: Int,
        appliedSettingsSeq: Int?, deviceLabel: String, generatedAtMs: Int64, routeHashes: [String]? = nil,
        preparedRunSetIds: [String]? = nil, routePackHashes: [String]? = nil
    ) {
        self.ownerId = ownerId
        self.needsCredential = needsCredential
        self.heldRunIds = heldRunIds
        self.heldGeneratedAtMs = heldGeneratedAtMs
        self.pendingUploads = pendingUploads
        self.appliedSettingsSeq = appliedSettingsSeq
        self.deviceLabel = deviceLabel
        self.generatedAtMs = generatedAtMs
        self.routeHashes = routeHashes
        self.routePackHashes = routePackHashes
        self.preparedRunSetIds = preparedRunSetIds
    }

    /// `true` after the runner unpaired the watch on the watch. Each other watch without an account asks for a credential.
    public var isUnpairedByRunner: Bool { ownerId == nil && !needsCredential }
}

/// The metadata of a recording file that the watch sends to the phone.
public struct RecordingRelayOffer: Codable, Hashable, Sendable {
    public var runId: String
    public var sha256: String
    public var byteCount: Int
    /// The account of the queue that holds the recording.
    public var ownerId: String
    public var title: String
    public var distanceM: Double
    public var durationSec: Double
    public var startedAtMs: Int64
    public var deviceLabel: String

    public init(
        runId: String, sha256: String, byteCount: Int, ownerId: String, title: String, distanceM: Double,
        durationSec: Double, startedAtMs: Int64, deviceLabel: String
    ) {
        self.runId = runId
        self.sha256 = sha256
        self.byteCount = byteCount
        self.ownerId = ownerId
        self.title = title
        self.distanceM = distanceM
        self.durationSec = durationSec
        self.startedAtMs = startedAtMs
        self.deviceLabel = deviceLabel
    }

    /// The JSON of the offer for the file metadata.
    public func encoded() -> Data? {
        try? WatchLinkEnvelope.makeEncoder().encode(self)
    }

    /// Reads the file metadata, or `nil` when it is not an offer.
    public static func decode(_ data: Data) -> RecordingRelayOffer? {
        try? JSONDecoder().decode(RecordingRelayOffer.self, from: data)
    }
}

/// The share of a file transfer that reached the phone. The note can be lost.
public struct RelayProgressNote: Codable, Hashable, Sendable {
    public var runId: String
    /// From 0 to 1.
    public var fraction: Double

    public init(runId: String, fraction: Double) {
        self.runId = runId
        self.fraction = fraction
    }
}

/// The answer of the phone to a relayed recording.
public struct RecordingRelayReceipt: Codable, Hashable, Sendable {
    public enum Outcome: Codable, Hashable, Sendable {
        /// The server gave a receipt for the same run and SHA-256.
        case stored
        /// The server has another recording for this run.
        case conflict
        /// The server refused the recording.
        case rejected(message: String)
        /// The bytes on the phone do not have the SHA-256 of the offer.
        case hashMismatch
        /// The recording belongs to another account than the account of the phone.
        case accountMismatch
    }

    public var runId: String
    public var sha256: String
    public var outcome: Outcome

    public init(runId: String, sha256: String, outcome: Outcome) {
        self.runId = runId
        self.sha256 = sha256
        self.outcome = outcome
    }
}

/// One message between the phone and the watch.
public enum WatchLinkMessage: Codable, Hashable, Sendable {
    /// Phone to watch, application context.
    case context(WatchLinkContext)
    /// Phone to watch, queued.
    case credential(WatchCredentialHandoff)
    /// Watch to phone, application context.
    case status(WatchLinkStatus)
    /// Watch to phone, queued.
    case credentialResult(WatchCredentialResult)
    /// Watch to phone, live. The message can be lost.
    case relayProgress(RelayProgressNote)
    /// Phone to watch, queued.
    case relayReceipt(RecordingRelayReceipt)

    private enum Kind: String, Codable {
        case context, credential, status, credentialResult, relayProgress, relayReceipt
    }

    private enum CodingKeys: String, CodingKey { case kind, body }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Kind.self, forKey: .kind) {
        case .context: self = .context(try container.decode(WatchLinkContext.self, forKey: .body))
        case .credential: self = .credential(try container.decode(WatchCredentialHandoff.self, forKey: .body))
        case .status: self = .status(try container.decode(WatchLinkStatus.self, forKey: .body))
        case .credentialResult: self = .credentialResult(try container.decode(WatchCredentialResult.self, forKey: .body))
        case .relayProgress: self = .relayProgress(try container.decode(RelayProgressNote.self, forKey: .body))
        case .relayReceipt: self = .relayReceipt(try container.decode(RecordingRelayReceipt.self, forKey: .body))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .context(body):
            try container.encode(Kind.context, forKey: .kind)
            try container.encode(body, forKey: .body)
        case let .credential(body):
            try container.encode(Kind.credential, forKey: .kind)
            try container.encode(body, forKey: .body)
        case let .status(body):
            try container.encode(Kind.status, forKey: .kind)
            try container.encode(body, forKey: .body)
        case let .credentialResult(body):
            try container.encode(Kind.credentialResult, forKey: .kind)
            try container.encode(body, forKey: .body)
        case let .relayProgress(body):
            try container.encode(Kind.relayProgress, forKey: .kind)
            try container.encode(body, forKey: .body)
        case let .relayReceipt(body):
            try container.encode(Kind.relayReceipt, forKey: .kind)
            try container.encode(body, forKey: .body)
        }
    }
}

/// The versioned frame of each WatchConnectivity payload.
///
/// Each payload is one dictionary `["leveret": Data]`. The data is the JSON of this envelope.
public struct WatchLinkEnvelope: Codable, Hashable, Sendable {
    public static let currentVersion = 1
    /// The key of the payload dictionary.
    public static let payloadKey = "leveret"

    public var version: Int
    public var message: WatchLinkMessage

    public init(message: WatchLinkMessage, version: Int = currentVersion) {
        self.version = version
        self.message = message
    }

    /// The JSON of the envelope with sorted keys, so equal messages give equal bytes.
    public func encoded() -> Data? {
        try? Self.makeEncoder().encode(self)
    }

    /// The JSON of `message` in an envelope of the current version.
    public static func encode(_ message: WatchLinkMessage) -> Data? {
        WatchLinkEnvelope(message: message).encoded()
    }

    /// Returns the message of `data`, or `nil` for another version or data that does not decode.
    public static func decode(_ data: Data) -> WatchLinkMessage? {
        guard let envelope = try? JSONDecoder().decode(WatchLinkEnvelope.self, from: data),
              envelope.version == currentVersion
        else { return nil }
        return envelope.message
    }

    static func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return encoder
    }
}
