import Foundation

// The Codable copies of the account documents in `packages/contract/src/Account.ts`.

/// The scope of a session, from `SessionScope`.
public enum SessionScope: String, Codable, Hashable, Sendable {
    /// A web or phone session with full access.
    case full
    /// A watch credential that can only read prepared runs and upload recordings.
    case watch

    /// The name of the scope for a person.
    public var title: String {
        switch self {
        case .full: "Full"
        case .watch: "Watch"
        }
    }
}

/// One active session of the runner, from `AccountSession`.
public struct AccountSession: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var scope: SessionScope
    /// The creation time in milliseconds since 1970.
    public var createdAt: Int64
    /// The last request time in milliseconds since 1970.
    public var lastSeenAt: Int64
    /// The end of the session in milliseconds since 1970, or `nil` from an older server.
    public var expiresAt: Int64?
    /// `true` for the session of this device. The server refuses to revoke it.
    public var current: Bool

    public init(id: String, label: String, scope: SessionScope, createdAt: Int64, lastSeenAt: Int64, expiresAt: Int64? = nil, current: Bool) {
        self.id = id
        self.label = label
        self.scope = scope
        self.createdAt = createdAt
        self.lastSeenAt = lastSeenAt
        self.expiresAt = expiresAt
        self.current = current
    }
}

/// The response of `GET /account/sessions`, from `AccountSessionsDocument`.
public struct AccountSessionsDocument: Codable, Hashable, Sendable {
    public var version: Int
    public var sessions: [AccountSession]

    public init(version: Int = 1, sessions: [AccountSession]) {
        self.version = version
        self.sessions = sessions
    }
}

/// The response of `DELETE /account/sessions/:sessionId`, from `RevokeSessionResponse`.
public struct RevokeSessionResponse: Codable, Hashable, Sendable {
    public var version: Int
    public var revokedSessionId: String
}

/// The counts of the data that an account deletion removes, from `AccountDeletionCounts`.
public struct AccountDeletionCounts: Codable, Hashable, Sendable {
    public var runs: Int
    public var routes: Int
    public var stretches: Int
    public var shoes: Int
    public var sessions: Int

    public init(runs: Int, routes: Int, stretches: Int, shoes: Int, sessions: Int) {
        self.runs = runs
        self.routes = routes
        self.stretches = stretches
        self.shoes = shoes
        self.sessions = sessions
    }

    /// The counts as one line, for example `214 runs, 6 routes, 3 stretches, 4 shoes, 3 sessions`.
    public var summary: String {
        [
            Self.count(runs, "run", "runs"),
            Self.count(routes, "route", "routes"),
            Self.count(stretches, "stretch", "stretches"),
            Self.count(shoes, "shoe", "shoes"),
            Self.count(sessions, "session", "sessions"),
        ].joined(separator: ", ")
    }

    private static func count(_ value: Int, _ one: String, _ many: String) -> String {
        "\(value) \(value == 1 ? one : many)"
    }
}

/// The deletion state of the account, from `AccountDeletionStatus`.
public struct AccountDeletionStatus: Codable, Hashable, Sendable {
    public var version: Int
    /// The deletion time as an ISO-8601 UTC text, or `nil` when no deletion is scheduled.
    public var scheduledFor: String?
    public var counts: AccountDeletionCounts

    public init(version: Int = 1, scheduledFor: String?, counts: AccountDeletionCounts) {
        self.version = version
        self.scheduledFor = scheduledFor
        self.counts = counts
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        scheduledFor = try container.decodeIfPresent(String.self, forKey: .scheduledFor)
        counts = try container.decode(AccountDeletionCounts.self, forKey: .counts)
    }

    /// The scheduled deletion time, or `nil` when no deletion is scheduled or the text does not parse.
    public var scheduledDate: Date? {
        guard let scheduledFor else { return nil }
        return Self.parse(scheduledFor)
    }

    /// The days from deletion scheduling to the deletion.
    public static let graceDays = 14

    /// Parses an ISO-8601 UTC text with or without fractional seconds.
    public static func parse(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: text) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: text)
    }

    /// Formats `date` as an ISO-8601 UTC text with milliseconds, as the server writes it.
    public static func format(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}

/// The first fields of the export archive of `GET /account/export`.
///
/// The phone keeps the archive bytes as the server sends them. This header only checks that the bytes
/// are an export archive before the phone offers the file.
public struct AccountExportHeader: Decodable, Hashable, Sendable {
    public var version: Int
    public var exportedAt: String
}
