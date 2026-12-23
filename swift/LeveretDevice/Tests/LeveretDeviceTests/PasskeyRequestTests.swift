import AuthenticationServices
import Foundation
import Testing
@testable import LeveretDevice

/// The end of a passkey request, and the errors of the system.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct PasskeyRequestTests {
    /// Starts a request and waits until it is open.
    private func open(_ request: PasskeyRequest<Int>) async -> Task<PasskeyRequest<Int>.Outcome, Never> {
        await withCheckedContinuation { started in
            var end: Task<PasskeyRequest<Int>.Outcome, Never>?
            end = Task { await request.outcome { Task { if let end { started.resume(returning: end) } } } }
        }
    }

    @Test func aCancelledRequestEndsWithTheAnswerOfTheSystem() async {
        let request = PasskeyRequest<Int>()
        let end = await open(request)
        var closes = 0
        request.cancel(limit: .seconds(30)) { closes += 1 }
        request.cancel(limit: .seconds(30)) { closes += 1 }
        try? await Task.sleep(for: .milliseconds(50))
        #expect(closes == 1 && request.isClosing && !request.hasEnded)
        let next = Task { await request.closed() }
        // The runner used the passkey at the moment of the cancel.
        request.end(.success(1))
        #expect(await end.value == .failure(.cancelled))
        await next.value
        #expect(request.hasEnded)
    }

    @Test func aCancelledRequestWithoutAnAnswerEndsAfterTheLimit() async {
        let request = PasskeyRequest<Int>()
        let end = await open(request)
        request.cancel(limit: .milliseconds(20)) {}
        #expect(await end.value == .failure(.cancelled))
    }

    @Test func aRequestEndsOneTime() async {
        let request = PasskeyRequest<Int>()
        let end = await open(request)
        request.end(.success(1))
        request.end(.success(2))
        request.cancel { Issue.record("The sheet is closed") }
        #expect(await end.value == .success(1))
        await request.closed()
    }

    /// The errors are those of iOS 27.2 for no passkey, a closed sheet and a build without the domain.
    @Test func onlyAFailureReasonTellsThatTheDeviceHasNoPasskey() {
        func error(_ code: ASAuthorizationError.Code, reason: String? = nil) -> NSError {
            NSError(domain: ASAuthorizationError.errorDomain, code: code.rawValue, userInfo: reason.map { [NSLocalizedFailureReasonErrorKey: $0] } ?? [:])
        }
        let missing = error(.canceled, reason: "Geen inloggegevens beschikbaar.")
        #expect(PasskeyError(missing, immediateOnly: true) == .notOnThisDevice)
        #expect(PasskeyError(missing, immediateOnly: false) == .cancelled)
        #expect(PasskeyError(error(.canceled), immediateOnly: true) == .cancelled)
        let unknownDomain = PasskeyError(error(.failed, reason: "Not associated with domain"), immediateOnly: true)
        guard case .notAvailable = unknownDomain else { Issue.record("\(unknownDomain)"); return }
        guard case .failed = PasskeyError(error(.unknown), immediateOnly: true) else { Issue.record("Unknown error"); return }
    }
}
