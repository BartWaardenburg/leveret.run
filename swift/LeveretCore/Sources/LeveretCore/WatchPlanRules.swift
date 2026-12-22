import Foundation

/// The days of the prepared runs against the calendar day of the watch.
///
/// The caller computes `today` from the clock and the time zone of the watch. So the labels are right after
/// midnight without a connection.
public enum WatchPlanDay {
    private static let weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    /// The label of a run, such as `Today`, `Tomorrow` or `Sun 27 Dec`, or `nil` for a text that is not a date.
    public static func label(date: String, today: String) -> String? {
        guard let day = IsoDay.epochDay(date), let current = IsoDay.epochDay(today) else { return nil }
        switch day - current {
        case 0: return "Today"
        case 1: return "Tomorrow"
        case -1: return "Yesterday"
        default:
            let parts = date.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3, months.indices.contains(parts[1] - 1) else { return nil }
            return "\(weekdays[IsoDay.mondayIndex(epochDay: day)]) \(parts[2]) \(months[parts[1] - 1])"
        }
    }

    /// The indexes of the runs in the order of the home screen: from today on by date, then the earlier days.
    public static func order(dates: [String], today: String) -> [Int] {
        let current = dates.indices.filter { dates[$0] >= today }.sorted { (dates[$0], $0) < (dates[$1], $1) }
        let earlier = dates.indices.filter { dates[$0] < today }.sorted { (dates[$1], $0) < (dates[$0], $1) }
        return current + earlier
    }

    /// The index of the first run from today on, or `nil` when each run is on an earlier day.
    public static func next(dates: [String], today: String) -> Int? {
        order(dates: dates, today: today).first { dates[$0] >= today }
    }
}

/// The conversion of a server number to a whole number. `Int(_:)` stops the application for a value that does not fit.
public enum WatchNumber {
    /// The nearest whole number, or `nil` for a value that is not finite or does not fit in 32 bits.
    public static func whole(_ value: Double) -> Int? {
        guard value.isFinite else { return nil }
        return Int32(exactly: value.rounded()).map(Int.init)
    }

    /// The nearest whole number as text, or `--` without a usable value.
    public static func text(_ value: Double?) -> String {
        value.flatMap(whole).map(String.init) ?? "--"
    }
}

extension PreparedStep {
    /// The longest time of a step in seconds: one day.
    public static let maximumSeconds = 86_400.0
    /// The longest distance of a step in meters.
    public static let maximumMeters = 1_000_000.0
    private static let maximumTarget = 100_000.0

    /// The step with numbers that the recorder and the screens can use.
    ///
    /// A length outside its range takes the nearest limit. A length that is not a number ends on the button.
    /// A target that is not a range of usable numbers is no target.
    public var bounded: PreparedStep {
        let boundedEnd: PreparedStepEnd
        switch end {
        case let .time(seconds):
            boundedEnd = seconds.isNaN ? .button : .time(seconds: min(max(seconds, 0), Self.maximumSeconds))
        case let .distance(meters):
            boundedEnd = meters.isNaN ? .button : .distance(meters: min(max(meters, 0), Self.maximumMeters))
        case .button:
            boundedEnd = .button
        }
        let isUsable: Bool
        switch target {
        case let .power(low, high), let .heartRate(low, high):
            isUsable = low <= high && low >= 0 && high <= Self.maximumTarget
        case let .pace(low, high):
            isUsable = [low, high].allSatisfy { $0 >= 0 && $0 <= Self.maximumTarget }
        case .none:
            isUsable = true
        }
        return PreparedStep(name: name, kind: kind, end: boundedEnd, target: isUsable ? target : .none)
    }
}

/// The account settings that the watch applied last, with the time of their context.
public struct WatchAppliedSettings: Codable, Hashable, Sendable {
    public private(set) var account: WatchAccountSettings?
    /// The time of the context of ``account``, in milliseconds since 1970.
    public private(set) var generatedAtMs: Int64

    public init(account: WatchAccountSettings? = nil, generatedAtMs: Int64 = 0) {
        self.account = account
        self.generatedAtMs = generatedAtMs
    }

    /// Applies the settings of a context, and returns the run settings after it, or `nil` when nothing changed.
    ///
    /// A lower `changeSeq` is an older context. An equal `changeSeq` can hold a new value, because the fitted
    /// critical power changes without an edit of the settings: the newest context then wins.
    /// A run setting changes only with a new `changeSeq` or a new account value, so a choice on the watch stays.
    public mutating func apply(
        _ incoming: WatchAccountSettings, generatedAtMs incomingMs: Int64, to settings: WatchRunSettings
    ) -> WatchRunSettings? {
        let isEdit: Bool
        if let account {
            guard incoming.changeSeq >= account.changeSeq else { return nil }
            isEdit = incoming.changeSeq > account.changeSeq
            guard isEdit || (incoming != account && incomingMs >= generatedAtMs) else { return nil }
        } else {
            isEdit = true
        }
        var run = settings
        if isEdit || incoming.powerSmoothingSec != account?.powerSmoothingSec,
           let window = WatchNumber.whole(incoming.powerSmoothingSec).flatMap(PowerSmoothingWindow.init(rawValue:)) {
            run.powerSmoothing = window
        }
        if isEdit || incoming.autoPauseEasy != account?.autoPauseEasy {
            switch (run.autoPause, incoming.autoPauseEasy) {
            case (.off, true): run.autoPause = .easyRuns
            case (.easyRuns, false): run.autoPause = .off
            default: break
            }
        }
        account = incoming
        generatedAtMs = incomingMs
        return run
    }
}

/// The account of the phone as the watch knows it from the contexts and the credentials.
///
/// The watch keeps its own token, so its recordings still upload to their owner after a sign-out on the phone.
/// The prepared runs and the routes belong to the account of the phone: when that account leaves, the watch
/// removes them and asks for no new ones until the account comes back.
public struct WatchPhoneAccount: Codable, Hashable, Sendable {
    /// The account on the phone against the account of the watch.
    public enum Presence: String, Codable, Hashable, Sendable {
        /// The account of the watch, or an account that the watch does not follow.
        case owner
        /// The phone has no account.
        case signedOut
        /// The phone has another account.
        case other
    }

    public enum Action: Hashable, Sendable {
        /// The context is for the account of the watch.
        case apply
        /// The phone left the account of the watch, or went from no account to another one.
        /// Remove the prepared runs and the routes.
        case removePlan
        case ignore
    }

    /// The account that the phone and the watch had in common last.
    private var linked: String?
    public private(set) var presence: Presence = .owner

    public init() {}

    private enum CodingKeys: String, CodingKey {
        case linked
        case presence
    }

    private enum OldKeys: String, CodingKey {
        case hidesPlan
    }

    /// The stored account, or a new one when `data` is `nil`. Data that does not decode hides the plan until the
    /// next context, because the plan can belong to an account that left the phone.
    public init(stored data: Data?) {
        guard let data else { return }
        if let account = try? JSONDecoder().decode(Self.self, from: data) {
            self = account
        } else {
            presence = .signedOut
        }
    }

    /// Reads also a record with `hidesPlan` in place of `presence`.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        linked = try container.decodeIfPresent(String.self, forKey: .linked)
        if container.contains(.presence) {
            presence = try container.decode(Presence.self, forKey: .presence)
        } else {
            let hidesPlan = try decoder.container(keyedBy: OldKeys.self).decode(Bool.self, forKey: .hidesPlan)
            presence = hidesPlan ? .signedOut : .owner
        }
    }

    /// `true` after the phone left the account of the watch.
    public var hidesPlan: Bool { presence != .owner }

    /// Takes the account of a context. An empty `contextAccount` is a phone without an account.
    ///
    /// A watch that paired with a code can have another account than the phone from the start. It keeps its plan.
    public mutating func receive(contextAccount: String, owner: String?) -> Action {
        guard let owner else { return .ignore }
        if contextAccount == owner {
            linked = owner
            presence = .owner
            return .apply
        }
        // A hidden plan shows that the two had one account, also when the record lost its name.
        guard linked == owner || hidesPlan else { return .ignore }
        let next: Presence = contextAccount.isEmpty ? .signedOut : .other
        guard next != presence else { return .ignore }
        presence = next
        return .removePlan
    }

    /// Takes a credential of the phone for `owner`, so the phone had that account when it sent the credential.
    ///
    /// A renewal for the same account changes nothing. A credential can arrive after the context of the next
    /// account, so only a context shows the plan again.
    public mutating func link(owner: String) {
        guard linked != owner else { return }
        // A hidden plan without a name comes from an old or damaged record. It stays hidden.
        if linked != nil { presence = .owner }
        linked = owner
    }
}

/// The order of the documents with prepared runs that reach the watch: answers of the server and contexts of the phone.
///
/// The time of the server decides when both documents have one. Else a context must have a later time than the held
/// document, and an answer must belong to a request that started after the last accepted document.
public struct WatchPlanOrder: Codable, Hashable, Sendable {
    /// The time of the held document on the watch or the phone, in milliseconds since 1970.
    public private(set) var acceptedAtMs: Int64?
    /// The time that the server gave the held document.
    private var serverMs: Int64?
    /// The number of the last request or context.
    private var count = 0
    private var acceptedCount = 0

    private enum CodingKeys: String, CodingKey {
        case acceptedAtMs = "generatedAtMs"
        case serverMs = "serverGeneratedAtMs"
    }

    public init() {}

    /// Starts a request. Give the result to ``acceptAnswer(request:serverMs:nowMs:)``.
    public mutating func startRequest() -> Int {
        count += 1
        return count
    }

    /// Returns `true` when the answer of `request` replaces the held document.
    /// `serverMs` is `nil` for a document of version 1.
    public mutating func acceptAnswer(request: Int, serverMs incoming: Int64?, nowMs: Int64) -> Bool {
        if let incoming, let serverMs {
            guard incoming >= serverMs else { return false }
        } else {
            guard request > acceptedCount else { return false }
        }
        acceptedCount = max(acceptedCount, request)
        serverMs = incoming
        acceptedAtMs = nowMs
        return true
    }

    /// Returns `true` when a context with the time `contextMs` replaces the held document.
    ///
    /// A document with the same time of the server is refused: the phone can remove runs from it to fit the link.
    public mutating func acceptContext(contextMs: Int64, serverMs incoming: Int64?) -> Bool {
        if let incoming, let serverMs {
            guard incoming > serverMs else { return false }
        } else if let acceptedAtMs {
            guard contextMs > acceptedAtMs else { return false }
        }
        count += 1
        acceptedCount = count
        serverMs = incoming
        acceptedAtMs = contextMs
        return true
    }

    /// Forgets the held document. A request that runs now stays older than the next accepted document.
    mutating func reset() {
        acceptedAtMs = nil
        serverMs = nil
        acceptedCount = count
    }
}
