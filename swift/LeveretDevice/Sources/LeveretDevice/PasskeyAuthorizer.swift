import Foundation

/// A failure of a passkey request.
public enum PasskeyError: Error, Equatable, Sendable {
    /// The runner closed the sheet, or the app cancelled the task of the request.
    case cancelled
    /// The system showed no sheet, because this device has no passkey that can answer.
    case notOnThisDevice
    /// The build or the domain does not allow passkeys.
    case notAvailable(String)
    case failed(String)
}

/// The signed assertion of a passkey sign-in.
public struct PasskeyAssertion: Equatable, Sendable {
    public var credentialId: Data
    public var clientDataJSON: Data
    public var authenticatorData: Data
    public var signature: Data
    /// The user handle of the passkey, or `nil` when the system gives none.
    public var userId: Data?

    public init(credentialId: Data, clientDataJSON: Data, authenticatorData: Data, signature: Data, userId: Data?) {
        self.credentialId = credentialId
        self.clientDataJSON = clientDataJSON
        self.authenticatorData = authenticatorData
        self.signature = signature
        self.userId = userId
    }
}

/// The attestation of a new passkey.
public struct PasskeyRegistration: Equatable, Sendable {
    public var credentialId: Data
    public var clientDataJSON: Data
    public var attestationObject: Data

    public init(credentialId: Data, clientDataJSON: Data, attestationObject: Data) {
        self.credentialId = credentialId
        self.clientDataJSON = clientDataJSON
        self.attestationObject = attestationObject
    }
}

/// The passkey requests of the system.
@MainActor
public protocol PasskeyAuthorizer: AnyObject {
    /// Asks for an assertion of one of the `allowedCredentials`. An empty list allows each passkey of the relying party.
    ///
    /// `userVerification` is the WebAuthn value of the server. With `immediateOnly`, the system shows no sheet when this
    /// device has no such passkey, and the request throws `notOnThisDevice`. A cancelled task closes the sheet.
    func assert(
        challenge: Data, relyingParty: String, allowedCredentials: [Data], userVerification: String?, immediateOnly: Bool
    ) async throws(PasskeyError) -> PasskeyAssertion
    /// Asks the system to create a passkey for a new account.
    func register(challenge: Data, relyingParty: String, userName: String, userId: Data) async throws(PasskeyError) -> PasskeyRegistration
}

/// An authorizer with fixed answers, for tests, previews and a build without the system framework.
@MainActor
public final class FakePasskeyAuthorizer: PasskeyAuthorizer {
    public var assertion: Result<PasskeyAssertion, PasskeyError>
    public var registration: Result<PasskeyRegistration, PasskeyError>
    /// The requests in order: `assert` or `register`, with the challenge.
    public private(set) var requests: [(kind: String, challenge: Data, immediateOnly: Bool)] = []

    public init(
        assertion: Result<PasskeyAssertion, PasskeyError> = .failure(.notAvailable("No passkey provider")),
        registration: Result<PasskeyRegistration, PasskeyError> = .failure(.notAvailable("No passkey provider"))
    ) {
        self.assertion = assertion
        self.registration = registration
    }

    public func assert(
        challenge: Data, relyingParty: String, allowedCredentials: [Data], userVerification: String?, immediateOnly: Bool
    ) async throws(PasskeyError) -> PasskeyAssertion {
        requests.append((kind: "assert", challenge: challenge, immediateOnly: immediateOnly))
        return try assertion.get()
    }

    public func register(challenge: Data, relyingParty: String, userName: String, userId: Data) async throws(PasskeyError) -> PasskeyRegistration {
        requests.append((kind: "register", challenge: challenge, immediateOnly: false))
        return try registration.get()
    }
}
