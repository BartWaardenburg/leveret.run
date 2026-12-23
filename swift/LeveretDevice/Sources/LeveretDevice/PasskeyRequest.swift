#if canImport(AuthenticationServices)
import AuthenticationServices
#endif
import Foundation

/// One passkey request of the system, which ends one time.
///
/// The system refuses a new request until the earlier one has its answer, also after a cancel. So a cancelled request
/// ends with that answer.
@MainActor
final class PasskeyRequest<Value: Sendable> {
    typealias Outcome = Result<Value, PasskeyError>

    private enum State {
        case ready
        case open(CheckedContinuation<Outcome, Never>)
        /// Cancelled, without the answer of the system.
        case closing(CheckedContinuation<Outcome, Never>)
        case ended
    }

    private var state = State.ready
    private var waiting: [CheckedContinuation<Void, Never>] = []

    var isClosing: Bool { if case .closing = state { true } else { false } }
    var hasEnded: Bool { if case .ended = state { true } else { false } }

    /// Starts the request and waits for its end.
    func outcome(of start: () -> Void) async -> Outcome {
        await withCheckedContinuation { continuation in
            state = .open(continuation)
            start()
        }
    }

    /// Takes the answer of the system. A cancelled request ignores its content.
    func end(_ answer: Outcome) {
        let (continuation, outcome): (CheckedContinuation<Outcome, Never>, Outcome)
        switch state {
        case .ready, .ended: return
        case let .open(open): (continuation, outcome) = (open, answer)
        case let .closing(closing): (continuation, outcome) = (closing, .failure(.cancelled))
        }
        state = .ended
        continuation.resume(returning: outcome)
        waiting.forEach { $0.resume() }
        waiting = []
    }

    /// Asks the system to `close` the sheet. Without an answer, the request ends after `limit`.
    func cancel(limit: Duration = .seconds(2), _ close: () -> Void) {
        guard case let .open(continuation) = state else { return }
        state = .closing(continuation)
        close()
        Task {
            try? await Task.sleep(for: limit)
            end(.failure(.cancelled))
        }
    }

    /// Waits for the end of a cancelled request.
    func closed() async {
        guard isClosing else { return }
        await withCheckedContinuation { waiting.append($0) }
    }
}

#if canImport(AuthenticationServices)
extension PasskeyError {
    /// Maps an error of `ASAuthorizationController`.
    ///
    /// The system has one code for a closed sheet and for a request that showed no sheet. Only the second one has a
    /// failure reason. The text of the reason depends on the language, and the time to the answer can be seconds.
    init(_ error: any Error, immediateOnly: Bool) {
        guard let authorization = error as? ASAuthorizationError else {
            self = .failed(error.localizedDescription)
            return
        }
        switch authorization.code {
        case .canceled:
            self = immediateOnly && authorization.errorUserInfo[NSLocalizedFailureReasonErrorKey] != nil ? .notOnThisDevice : .cancelled
        case .failed, .notHandled: self = .notAvailable(authorization.localizedDescription)
        default: self = .failed(authorization.localizedDescription)
        }
    }
}
#endif
