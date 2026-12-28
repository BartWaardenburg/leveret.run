import Foundation

/// The metadata of a route file that the phone sends to the watch.
///
/// The body of the file is the JSON of one `WatchRoute` of `GET /prepared-runs`.
public struct WatchRouteFile: Codable, Hashable, Sendable {
    private static let kind = "route"

    public var routeId: String
    /// The hash of the line. A new line of the same route has another hash.
    public var hash: String

    public init(routeId: String, hash: String) {
        self.routeId = routeId
        self.hash = hash
    }

    private enum CodingKeys: String, CodingKey { case kind, routeId, hash }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        guard kind == Self.kind else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "Not a route file.")
        }
        routeId = try container.decode(String.self, forKey: .routeId)
        hash = try container.decode(String.self, forKey: .hash)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(Self.kind, forKey: .kind)
        try container.encode(routeId, forKey: .routeId)
        try container.encode(hash, forKey: .hash)
    }

    /// The JSON for the file metadata.
    public func encoded() -> Data? {
        try? WatchLinkEnvelope.makeEncoder().encode(self)
    }

    /// Reads the file metadata, or `nil` when it does not describe a route file.
    public static func decode(_ data: Data) -> WatchRouteFile? {
        try? JSONDecoder().decode(WatchRouteFile.self, from: data)
    }
}

/// The metadata of a route pack file that the phone sends to the watch.
///
/// The body of the file is one binary `LRP1` route pack.
public struct WatchRoutePackFile: Codable, Hashable, Sendable {
    private static let kind = "routePack"

    /// The hash of the route line.
    public var hash: String
    /// The tileset hash of the map archive that built the pack.
    public var tilesetHash: String

    public init(hash: String, tilesetHash: String) {
        self.hash = hash
        self.tilesetHash = tilesetHash
    }

    private enum CodingKeys: String, CodingKey { case kind, hash, tilesetHash }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        guard kind == Self.kind else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "Not a route pack file.")
        }
        hash = try container.decode(String.self, forKey: .hash)
        tilesetHash = try container.decode(String.self, forKey: .tilesetHash)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(Self.kind, forKey: .kind)
        try container.encode(hash, forKey: .hash)
        try container.encode(tilesetHash, forKey: .tilesetHash)
    }

    /// The JSON for the file metadata.
    public func encoded() -> Data? {
        try? WatchLinkEnvelope.makeEncoder().encode(self)
    }

    /// Reads the file metadata, or `nil` when it does not describe a route pack file.
    public static func decode(_ data: Data) -> WatchRoutePackFile? {
        try? JSONDecoder().decode(WatchRoutePackFile.self, from: data)
    }
}

/// The route files that the phone sent and the route files that the watch reports.
///
/// The ledger decides which hashes to send. It does no transfer.
public struct WatchRouteLedger: Codable, Hashable, Sendable {
    /// The time without a report after which the phone sends a hash again.
    public static let resendAfterMs: Int64 = 10 * 60 * 1000

    /// The time of the last send of each hash that the watch did not report after it.
    private var sentAtMs: [String: Int64] = [:]
    /// The hashes on the watch, or `nil` before a watch build with routes sent a status.
    private var held: Set<String>?

    public init() {}

    /// Stores the `routeHashes` of a watch status. A watch build without routes gives `nil`.
    public mutating func report(_ routeHashes: [String]?) {
        held = routeHashes.map(Set.init)
        for hash in routeHashes ?? [] { sentAtMs[hash] = nil }
    }

    /// Stores the send of a hash.
    public mutating func markSent(_ hash: String, nowMs: Int64) {
        sentAtMs[hash] = nowMs
    }

    /// `true` when the last report of the watch has the hash.
    public func isOnWatch(_ hash: String) -> Bool {
        held?.contains(hash) ?? false
    }

    /// The hashes of `wanted` to send now, in their order and each one time.
    ///
    /// The result is empty for a watch that never reported route hashes, because that build cannot read them.
    public func hashesToSend(wanted: [String], nowMs: Int64) -> [String] {
        guard let held else { return [] }
        var seen = held
        return wanted.filter { hash in
            guard seen.insert(hash).inserted else { return false }
            guard let sent = sentAtMs[hash] else { return true }
            // A clock that moved back must not stop the send.
            return abs(nowMs - sent) >= Self.resendAfterMs
        }
    }
}
