import Foundation

/// Decides when the watch starts an upload pass, so one pass runs at a time and none runs while the server limits the account.
public struct UploadPassGate: Sendable {
    private enum Pass {
        case idle
        case running
        /// A request came during the pass, so another pass follows it.
        case runningWithRequest
    }

    private var pass = Pass.idle
    private var resumesAt = Date.distantPast

    public init() {}

    /// Asks for a pass at `now`. Returns `true` when the caller must run one, and then call ``passEnded(at:)`` after it.
    ///
    /// A request during a pass gives another pass after it. A request during a limit starts nothing.
    public mutating func requestPass(at now: Date) -> Bool {
        guard now >= resumesAt else { return false }
        guard pass == .idle else {
            pass = .runningWithRequest
            return false
        }
        pass = .running
        return true
    }

    /// Ends a pass at `now`. Returns `true` when the caller must run another one.
    ///
    /// The pass itself can meet the limit, so a request from before that limit starts nothing.
    public mutating func passEnded(at now: Date) -> Bool {
        let runsAgain = pass == .runningWithRequest && now >= resumesAt
        pass = runsAgain ? .running : .idle
        return runsAgain
    }

    /// Stops each new pass until `date`, because the server refused a request of the account.
    public mutating func limit(until date: Date) {
        resumesAt = max(resumesAt, date)
    }
}
