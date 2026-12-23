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

    public func assert(
        challenge: Data, relyingParty: String, allowedCredentials: [Data], userVerification: String?, immediateOnly: Bool
    ) async throws(PasskeyError) -> PasskeyAssertion {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: relyingParty)
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        request.allowedCredentials = allowedCredentials.map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
        request.userVerificationPreference = userVerification.map { .init(rawValue: $0) } ?? .preferred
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
        await running?.request.closed()
        guard running?.request.hasEnded != false else { throw .failed("Another passkey request is open.") }
        guard let anchor = Self.anchor() else { throw .notAvailable("No window for the passkey sheet.") }
        guard !Task.isCancelled else { throw .cancelled }
        let delegate = RequestDelegate(anchor: anchor, immediateOnly: immediateOnly)
        running = delegate
        let result = await withTaskCancellationHandler {
            await delegate.perform(request)
        } onCancel: {
            Task { @MainActor in delegate.cancel() }
        }
        if running === delegate { running = nil }
        return try result.get()
    }

    /// The key window of the active scene, or `nil` without a window.
    private static func anchor() -> ASPresentationAnchor? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return active?.windows.first(where: \.isKeyWindow) ?? active?.windows.first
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

/// The delegate of one controller request.
@MainActor
private final class RequestDelegate: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    let request = PasskeyRequest<PasskeyCredential>()
    private let anchor: ASPresentationAnchor
    private let immediateOnly: Bool
    private var controller: ASAuthorizationController?

    init(anchor: ASPresentationAnchor, immediateOnly: Bool) { (self.anchor, self.immediateOnly) = (anchor, immediateOnly) }

    func perform(_ authorization: ASAuthorizationRequest) async -> Result<PasskeyCredential, PasskeyError> {
        let controller = ASAuthorizationController(authorizationRequests: [authorization])
        self.controller = controller
        controller.delegate = self
        controller.presentationContextProvider = self
        defer { self.controller = nil }
        return await request.outcome {
            if immediateOnly {
                controller.performRequests(options: .preferImmediatelyAvailableCredentials)
            } else {
                controller.performRequests()
            }
        }
    }

    /// Closes the sheet. A request that ended stays as it is.
    func cancel() {
        request.cancel { controller?.cancel() }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = PasskeyCredential(authorization.credential) else {
            return request.end(.failure(.failed("The system gave an unknown credential.")))
        }
        request.end(.success(credential))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        request.end(.failure(PasskeyError(error, immediateOnly: immediateOnly)))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        anchor
    }
}
#endif
