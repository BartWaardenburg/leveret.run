#if os(iOS)
import AuthenticationServices
import Foundation
import UIKit

/// The passkey requests of `ASAuthorizationController` with the platform provider.
///
/// The relying party must match the `webcredentials` associated domain of the build. A build without
/// that entitlement gets `PasskeyError.notAvailable`.
@MainActor
public final class ASPasskeyAuthorizer: PasskeyAuthorizer {
    /// The delegate of the running request. The controller keeps a weak reference, so the authorizer keeps it.
    private var running: RequestDelegate?

    public init() {}

    public func assert(challenge: Data, relyingParty: String, immediateOnly: Bool) async throws(PasskeyError) -> PasskeyAssertion {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: relyingParty)
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        request.userVerificationPreference = .preferred
        guard case let .assertion(assertion) = try await perform(request, immediateOnly: immediateOnly) else {
            throw .failed("The system gave no passkey assertion.")
        }
        return assertion
    }

    public func register(challenge: Data, relyingParty: String, userName: String, userId: Data) async throws(PasskeyError) -> PasskeyRegistration {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: relyingParty)
        let request = provider.createCredentialRegistrationRequest(challenge: challenge, name: userName, userID: userId)
        request.userVerificationPreference = .preferred
        guard case let .registration(registration) = try await perform(request, immediateOnly: false) else {
            throw .failed("The system gave no passkey registration.")
        }
        return registration
    }

    private func perform(_ request: ASAuthorizationRequest, immediateOnly: Bool) async throws(PasskeyError) -> PasskeyCredential {
        guard running == nil else { throw .failed("Another passkey request is open.") }
        guard let anchor = Self.anchor() else { throw .notAvailable("No window for the passkey sheet.") }
        let result: Result<PasskeyCredential, PasskeyError> = await withCheckedContinuation { continuation in
            let delegate = RequestDelegate(anchor: anchor) { result in continuation.resume(returning: result) }
            running = delegate
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = delegate
            controller.presentationContextProvider = delegate
            if immediateOnly {
                controller.performRequests(options: .preferImmediatelyAvailableCredentials)
            } else {
                controller.performRequests()
            }
        }
        running = nil
        return try result.get()
    }

    /// The key window of the active scene, or `nil` without a window.
    private static func anchor() -> ASPresentationAnchor? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return active?.windows.first(where: \.isKeyWindow) ?? active?.windows.first
    }

    /// Maps an error of the controller: cancel, no provider, or another failure.
    nonisolated static func map(_ error: any Error) -> PasskeyError {
        guard let authorization = error as? ASAuthorizationError else { return .failed(error.localizedDescription) }
        switch authorization.code {
        case .canceled: return .cancelled
        case .failed, .notHandled: return .notAvailable(authorization.localizedDescription)
        default: return .failed(authorization.localizedDescription)
        }
    }
}

/// The values of a credential of the system, copied out of the system objects.
enum PasskeyCredential: Sendable {
    case assertion(PasskeyAssertion)
    case registration(PasskeyRegistration)

    init?(_ credential: any ASAuthorizationCredential) {
        if let assertion = credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion {
            self = .assertion(PasskeyAssertion(
                credentialId: assertion.credentialID,
                clientDataJSON: assertion.rawClientDataJSON,
                authenticatorData: assertion.rawAuthenticatorData,
                signature: assertion.signature,
                userId: assertion.userID.isEmpty ? nil : assertion.userID
            ))
        } else if let registration = credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
                  let attestation = registration.rawAttestationObject {
            self = .registration(PasskeyRegistration(
                credentialId: registration.credentialID,
                clientDataJSON: registration.rawClientDataJSON,
                attestationObject: attestation
            ))
        } else {
            return nil
        }
    }
}

/// The delegate of one controller request. It calls `finish` one time.
@MainActor
private final class RequestDelegate: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private let anchor: ASPresentationAnchor
    private var finish: ((Result<PasskeyCredential, PasskeyError>) -> Void)?

    init(anchor: ASPresentationAnchor, finish: @escaping (Result<PasskeyCredential, PasskeyError>) -> Void) {
        self.anchor = anchor
        self.finish = finish
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = PasskeyCredential(authorization.credential) else {
            complete(.failure(.failed("The system gave an unknown credential.")))
            return
        }
        complete(.success(credential))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        complete(.failure(ASPasskeyAuthorizer.map(error)))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        anchor
    }

    private func complete(_ result: Result<PasskeyCredential, PasskeyError>) {
        let finish = finish
        self.finish = nil
        finish?(result)
    }
}
#endif
