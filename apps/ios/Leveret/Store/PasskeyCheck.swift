import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import Observation

/// The reason that a sensitive action did not get its passkey check.
enum PasskeyCheckProblem: Hashable, Sendable {
    /// The server asks for a check.
    case required
    /// The runner closed the check, or left the page or the session. Nothing changed, so no screen shows it.
    case dismissed
    /// The server did not take the passkey.
    case refused
    /// The server allows no more checks for now. A new sign-in also works.
    case tooMany
    /// The server knows no passkey of the account.
    case noPasskey
    /// This iPhone cannot use a passkey for this server. The text gives the reason.
    case unavailable(String)
    case failed(String)

    static let notInThisBuild = "Passkeys are not available in this build."

    var message: String {
        switch self {
        case .required: "Passkey check needed"
        case .dismissed: "Stopped"
        case .refused: "The passkey was not accepted."
        case .tooMany: "Too many passkey checks. Try again later, or sign out and sign in again."
        case .noPasskey: "This account has no passkey."
        case let .unavailable(reason): "\(reason) Use the web."
        case let .failed(text): text
        }
    }
}

/// The passkey check before a sensitive action (ADR 0009).
///
/// The server refuses the action when the session has no recent check. ``run(on:in:_:)`` then asks for the passkey and
/// sends the action again, so the runner taps one time. Only the answer of the server tells that a check is needed.
@MainActor
@Observable
final class PasskeyCheck {
    /// The session of an action. The check and the action use the same token.
    struct Session: Sendable {
        let service: PasskeyService
        let token: String
    }

    private typealias Outcome = Result<Void, PhoneAPIError>

    /// One check. The actions that need it at the same time share it, because the system shows one sheet.
    private struct Running {
        let id: UUID
        let task: Task<Void, Never>
        /// The actions that wait for the check. The wait of an action ends with the check or with that action.
        var waiting: [UUID: CheckedContinuation<Outcome, Never>] = [:]
    }

    /// `true` while the app asks if a passkey of another device can answer, because this iPhone has none.
    private(set) var offersOtherDevice = false
    /// The open pages with sensitive actions.
    private(set) var openPages: Set<UUID> = []
    /// The page of each action that can still ask for a passkey.
    @ObservationIgnored private var actions: [UUID: UUID] = [:]
    @ObservationIgnored private var running: Running?
    /// The last check, which can still close its sheet.
    @ObservationIgnored private var last: Task<Void, Never>?
    @ObservationIgnored private var offer: CheckedContinuation<Bool, Never>?
    private let passkeys: any PasskeyAuthorizer

    init(passkeys: any PasskeyAuthorizer) { self.passkeys = passkeys }

    // MARK: Pages and sessions

    func isOpen(_ page: UUID) -> Bool { openPages.contains(page) }

    func pageOpened(_ page: UUID) { openPages.insert(page) }

    /// Ends the check of each action of the page. The action does not go on, also when the runner comes back.
    func pageClosed(_ page: UUID) {
        openPages.remove(page)
        for (action, owner) in actions where owner == page { end(action) }
    }

    /// Ends the check of each action of the earlier session.
    func sessionChanged() {
        actions.keys.forEach(end)
    }

    // MARK: Actions

    /// Runs `action`, and runs it one more time after the check that the server asked for.
    ///
    /// Throws `dismissed` when the check gave no passkey, or when the page or the session closed before its end.
    func run<Value: Sendable>(
        on page: UUID?, in session: Session, _ action: () async throws(PhoneAPIError) -> Value
    ) async throws(PhoneAPIError) -> Value {
        let id = UUID()
        if let page {
            // A tap can still arrive while the page closes.
            guard isOpen(page) else { throw .passkeyCheck(.dismissed) }
            actions[id] = page
        }
        defer { end(id) }
        do {
            return try await action()
        } catch {
            // An action without a page has no place for a check, so its screen shows the error.
            guard error == .passkeyCheck(.required), page != nil else { throw error }
        }
        try await confirm(id, session)
        return try await action()
    }

    /// Waits for the check of an action that can still go on.
    private func confirm(_ action: UUID, _ session: Session) async throws(PhoneAPIError) {
        guard actions[action] != nil, !Task.isCancelled else { throw .passkeyCheck(.dismissed) }
        let outcome = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                var check = running ?? start(session)
                check.waiting[action] = continuation
                running = check
            }
        } onCancel: {
            Task { @MainActor in self.end(action) }
        }
        guard actions[action] != nil, !Task.isCancelled else { throw .passkeyCheck(.dismissed) }
        try outcome.get()
    }

    /// Drops an action and ends its wait. A check without an action closes its sheet.
    private func end(_ action: UUID) {
        actions[action] = nil
        guard let continuation = running?.waiting.removeValue(forKey: action) else { return }
        continuation.resume(returning: .failure(.passkeyCheck(.dismissed)))
        guard running?.waiting.isEmpty == true else { return }
        running?.task.cancel()
        running = nil
        answerOtherDevice(false)
    }

    // MARK: The check

    private func start(_ session: Session) -> Running {
        let id = UUID()
        let earlier = last
        let task = Task {
            // The system refuses a second sheet while the first one closes.
            await earlier?.value
            let outcome: Outcome
            do throws(PhoneAPIError) {
                try await check(session)
                outcome = .success(())
            } catch {
                outcome = .failure(error)
            }
            finish(id, outcome)
        }
        last = task
        return Running(id: id, task: task)
    }

    /// Gives the outcome to the waiting actions. A cancelled check has none, and a newer check can already run.
    private func finish(_ id: UUID, _ outcome: Outcome) {
        guard let check = running, check.id == id else { return }
        // An action that comes after the end of this check needs its own one.
        running = nil
        check.waiting.values.forEach { $0.resume(returning: outcome) }
    }

    private func check(_ session: Session) async throws(PhoneAPIError) {
        try throwIfClosed()
        let options = try await options(session)
        try throwIfClosed()
        // Without this rule, the system offers each passkey of the server.
        guard !options.allowedCredentials.isEmpty else { throw .passkeyCheck(.noPasskey) }
        let assertion = try await assertion(options)
        try throwIfClosed()
        let body = PasskeyWire.loginBody(
            challengeId: options.challengeId, deviceLabel: nil, credentialId: assertion.credentialId, clientDataJSON: assertion.clientDataJSON,
            authenticatorData: assertion.authenticatorData, signature: assertion.signature, userHandle: assertion.userId
        )
        do { try await session.service.checkVerify(body: body, token: session.token) } catch { throw Self.problem(error) }
    }

    private func throwIfClosed() throws(PhoneAPIError) {
        if Task.isCancelled { throw .passkeyCheck(.dismissed) }
    }

    private func options(_ session: Session) async throws(PhoneAPIError) -> PasskeyLoginOptions {
        let document: Data
        do { document = try await session.service.checkOptions(token: session.token) } catch { throw Self.problem(error) }
        do {
            return try PasskeyWire.loginOptions(from: document)
        } catch {
            switch error {
            case .malformed: throw .passkeyCheck(.failed(error.message))
            case .wrongRelyingParty: throw .passkeyCheck(.unavailable(error.message))
            }
        }
    }

    /// Asks for a passkey of this iPhone. Without one, the runner can use another device.
    private func assertion(_ options: PasskeyLoginOptions) async throws(PhoneAPIError) -> PasskeyAssertion {
        do {
            return try await ask(options, immediateOnly: true)
        } catch {
            guard error == .notOnThisDevice else { throw Self.problem(error) }
        }
        guard await offerOtherDevice(), !Task.isCancelled else { throw .passkeyCheck(.dismissed) }
        do { return try await ask(options, immediateOnly: false) } catch { throw Self.problem(error) }
    }

    private func ask(_ options: PasskeyLoginOptions, immediateOnly: Bool) async throws(PasskeyError) -> PasskeyAssertion {
        try await passkeys.assert(
            challenge: options.challenge, relyingParty: options.relyingParty, allowedCredentials: options.allowedCredentials,
            userVerification: options.userVerification, immediateOnly: immediateOnly
        )
    }

    private static func problem(_ error: PasskeyError) -> PhoneAPIError {
        switch error {
        case .cancelled, .notOnThisDevice: .passkeyCheck(.dismissed)
        case .notAvailable: .passkeyCheck(.unavailable(PasskeyCheckProblem.notInThisBuild))
        case let .failed(text): .passkeyCheck(.failed(text))
        }
    }

    private static func problem(_ error: PasskeyServiceError) -> PhoneAPIError {
        switch error {
        case .unauthorized: .unauthorized
        case .rejected: .passkeyCheck(.refused)
        case .rateLimited: .passkeyCheck(.tooMany)
        case let .unavailable(text): .unavailable(text)
        }
    }

    // MARK: Another device

    private func offerOtherDevice() async -> Bool {
        guard !Task.isCancelled else { return false }
        return await withCheckedContinuation { continuation in
            offer = continuation
            offersOtherDevice = true
        }
    }

    /// The answer of the runner to the offer. Without an open offer it does nothing.
    func answerOtherDevice(_ accepts: Bool) {
        offersOtherDevice = false
        let offer = offer
        self.offer = nil
        offer?.resume(returning: accepts)
    }
}
