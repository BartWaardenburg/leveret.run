import Foundation

/// The state of the WatchConnectivity session on one side.
public struct WatchLinkState: Equatable, Sendable {
    public var isActivated: Bool
    /// On the phone: a watch is paired and has Leveret installed. On the watch: always `true`.
    public var hasCounterpart: Bool
    public var isReachable: Bool

    public init(isActivated: Bool, hasCounterpart: Bool, isReachable: Bool) {
        self.isActivated = isActivated
        self.hasCounterpart = hasCounterpart
        self.isReachable = isReachable
    }

    public static let inactive = WatchLinkState(isActivated: false, hasCounterpart: false, isReachable: false)
}

/// One event of the session.
public enum WatchLinkEvent: Sendable {
    case stateChanged(WatchLinkState)
    /// The newest application context of the other side.
    case context(Data)
    /// One queued message, in order, also after a restart.
    case queued(Data)
    /// One live message.
    case message(Data)
    /// A received file, already moved to a folder that the application owns.
    case file(URL, metadata: Data)
    case transferProgress(runId: String, fraction: Double)
    case transferFinished(runId: String, error: String?)
}

/// A failure of a session request.
public enum WatchLinkError: Error, Equatable, Sendable {
    /// The session is not activated, or the device has no counterpart.
    case notActivated
    /// The other side cannot take a live message now.
    case notReachable
    case failed(String)
}

/// The WatchConnectivity session of one side, behind a protocol so tests can use a fake pair.
///
/// Each payload is the JSON of a `WatchLinkEnvelope`. The session token goes only in a queued message.
@MainActor
public protocol WatchLinkSession: AnyObject {
    var state: WatchLinkState { get }
    /// The events of the session. The stream has one consumer.
    var events: AsyncStream<WatchLinkEvent> { get }
    func activate()
    /// Replaces the application context. The system keeps the last context on disk.
    func updateContext(_ payload: Data) throws(WatchLinkError)
    /// Queues a message. The system delivers it in order, also after a restart.
    func sendQueued(_ payload: Data)
    /// Cancels each queued message that did not arrive yet and that `matches` accepts.
    func cancelQueued(where matches: (Data) -> Bool)
    /// Sends a live message. It fails when the other side is not reachable.
    func sendLive(_ payload: Data) async throws(WatchLinkError)
    /// Sends a file with its metadata. Progress and the end come as events.
    func transferFile(at url: URL, runId: String, metadata: Data)
    func cancelTransfer(runId: String)
}

/// Two connected fake sessions: `phone` and `watch`.
///
/// The fake delivers each event to the event list of the other side at once. A test reads the list
/// with `drain()`. The test can make the watch unreachable, hold the delivery, drop a live message
/// and replay a queued message.
@MainActor
public final class FakeWatchLinkPair {
    public let phone: FakeWatchLinkSession
    public let watch: FakeWatchLinkSession

    /// The folder where the fake puts a received file.
    public let inbox: URL

    public init(inbox: URL = FileManager.default.temporaryDirectory.appendingPathComponent("fake-watchlink-\(UUID().uuidString)")) {
        self.inbox = inbox
        phone = FakeWatchLinkSession(side: "phone", inbox: inbox.appendingPathComponent("phone"))
        watch = FakeWatchLinkSession(side: "watch", inbox: inbox.appendingPathComponent("watch"))
        phone.peer = watch
        watch.peer = phone
    }

    /// Sets the reachability of both sides.
    public func setReachable(_ reachable: Bool) {
        phone.isReachable = reachable
        watch.isReachable = reachable
    }
}

/// One side of a ``FakeWatchLinkPair``.
@MainActor
public final class FakeWatchLinkSession: WatchLinkSession {
    public let side: String
    let inbox: URL
    weak var peer: FakeWatchLinkSession?

    public var isReachable = true
    /// When `true`, the queued messages and files wait until ``release()``.
    public var holdsDelivery = false
    /// When `true`, each live message goes nowhere without an error.
    public var dropsLiveMessages = false

    public private(set) var state = WatchLinkState.inactive
    public let events: AsyncStream<WatchLinkEvent>
    private let continuation: AsyncStream<WatchLinkEvent>.Continuation

    /// The events that reached this side and that the test did not drain yet.
    private var delivered: [WatchLinkEvent] = []
    /// The queued messages that this side sent, in order.
    public private(set) var sentQueued: [Data] = []
    /// The application contexts that this side sent, in order.
    public private(set) var sentContexts: [Data] = []
    /// The live messages that this side sent, in order, also the dropped ones.
    public private(set) var sentLive: [Data] = []
    /// The runs of the file transfers that this side started.
    public private(set) var startedTransfers: [String] = []
    public private(set) var cancelledTransfers: [String] = []

    /// The deliveries that wait, with the payload of a queued message.
    private var held: [(message: Data?, work: () -> Void)] = []
    private var pendingTransfers: [String: () -> Void] = [:]

    init(side: String, inbox: URL) {
        self.side = side
        self.inbox = inbox
        (events, continuation) = AsyncStream.makeStream(of: WatchLinkEvent.self)
    }

    public func activate() {
        state = WatchLinkState(isActivated: true, hasCounterpart: true, isReachable: isReachable)
        receive(.stateChanged(state))
    }

    public func updateContext(_ payload: Data) throws(WatchLinkError) {
        guard state.isActivated else { throw .notActivated }
        sentContexts.append(payload)
        peer?.receive(.context(payload))
    }

    public func sendQueued(_ payload: Data) {
        sentQueued.append(payload)
        deliver(message: payload) { [weak peer] in peer?.receive(.queued(payload)) }
    }

    public func cancelQueued(where matches: (Data) -> Bool) {
        held.removeAll { $0.message.map(matches) == true }
    }

    public func sendLive(_ payload: Data) async throws(WatchLinkError) {
        sentLive.append(payload)
        guard isReachable, peer?.isReachable == true else { throw .notReachable }
        if dropsLiveMessages { return }
        peer?.receive(.message(payload))
    }

    public func transferFile(at url: URL, runId: String, metadata: Data) {
        startedTransfers.append(runId)
        let copy: () -> Void = { [weak self] in
            guard let self, let peer = self.peer, self.pendingTransfers[runId] != nil else { return }
            self.pendingTransfers[runId] = nil
            do {
                try FileManager.default.createDirectory(at: peer.inbox, withIntermediateDirectories: true)
                let target = peer.inbox.appendingPathComponent("\(UUID().uuidString)-\(url.lastPathComponent)")
                try FileManager.default.copyItem(at: url, to: target)
                self.receive(.transferProgress(runId: runId, fraction: 1))
                peer.receive(.file(target, metadata: metadata))
                self.receive(.transferFinished(runId: runId, error: nil))
            } catch {
                self.receive(.transferFinished(runId: runId, error: error.localizedDescription))
            }
        }
        pendingTransfers[runId] = copy
        deliver(copy)
    }

    public func cancelTransfer(runId: String) {
        cancelledTransfers.append(runId)
        pendingTransfers[runId] = nil
    }

    /// Delivers each held message and file in order. A cancelled transfer does not arrive.
    public func release() {
        let work = held
        held = []
        for item in work { item.work() }
    }

    /// Delivers the queued message at `index` of ``sentQueued`` one more time, as the system can after a restart.
    public func replayQueued(at index: Int) {
        guard sentQueued.indices.contains(index) else { return }
        peer?.receive(.queued(sentQueued[index]))
    }

    /// Returns the events that reached this side since the last call.
    public func drain() -> [WatchLinkEvent] {
        let events = delivered
        delivered = []
        return events
    }

    func receive(_ event: WatchLinkEvent) {
        delivered.append(event)
        continuation.yield(event)
    }

    private func deliver(message: Data? = nil, _ work: @escaping () -> Void) {
        if holdsDelivery {
            held.append((message, work))
        } else {
            work()
        }
    }
}
