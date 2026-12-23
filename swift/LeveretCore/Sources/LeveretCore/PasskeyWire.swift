import Foundation

/// A failure to read the passkey options of the server.
public enum PasskeyWireError: Error, Equatable, Sendable {
    /// The document is not the options document of the API.
    case malformed(String)
    /// The options name another relying party than the one of the app.
    case wrongRelyingParty(String)

    /// A short text for the sign-in screen.
    public var message: String {
        switch self {
        case .malformed: "The server sent sign-in options that Leveret cannot read."
        case .wrongRelyingParty: PasskeyWire.unsupportedServerMessage
        }
    }
}

/// The values of `POST /auth/passkey/login/options` and `POST /auth/passkey/check/options` that the iPhone needs.
public struct PasskeyLoginOptions: Equatable, Sendable {
    public var challengeId: String
    public var challenge: Data
    public var relyingParty: String
    /// The `userVerification` value of the options, for example `preferred`.
    public var userVerification: String?
    /// The identifiers of the passkeys that can answer. Empty at a sign-in, which takes each passkey of the relying party.
    public var allowedCredentials: [Data]

    public init(
        challengeId: String, challenge: Data, relyingParty: String, userVerification: String?, allowedCredentials: [Data] = []
    ) {
        self.challengeId = challengeId
        self.challenge = challenge
        self.relyingParty = relyingParty
        self.allowedCredentials = allowedCredentials
        self.userVerification = userVerification
    }
}

/// The values of `POST /auth/passkey/register/options` that the iPhone needs.
public struct PasskeyRegistrationOptions: Equatable, Sendable {
    public var challengeId: String
    public var challenge: Data
    public var relyingParty: String
    /// The WebAuthn user handle of the new account.
    public var userId: Data
    public var userName: String
    public var userVerification: String?

    public init(
        challengeId: String, challenge: Data, relyingParty: String, userId: Data, userName: String, userVerification: String?
    ) {
        self.challengeId = challengeId
        self.challenge = challenge
        self.relyingParty = relyingParty
        self.userId = userId
        self.userName = userName
        self.userVerification = userVerification
    }
}

/// The wire format of the passkey requests of the API.
///
/// The API sends the options of `@simplewebauthn/server` inside `{ challengeId, options }`. Each byte
/// field is base64url without padding. The bodies of the two verify requests use the JSON form of a
/// WebAuthn credential that the same library reads.
public enum PasskeyWire {
    /// The relying party of the app: the domain of the associated domain entitlement.
    public static let relyingParty = "leveret.run"
    /// The text for options with another relying party.
    public static let unsupportedServerMessage = "This server does not support passkeys on iPhone."
    /// The transports that a passkey of this iPhone supports.
    public static let platformTransports = ["internal", "hybrid"]

    /// Reads the options of a sign-in or of a passkey check. Ignores the keys that the iPhone does not use.
    public static func loginOptions(
        from data: Data,
        expectedRelyingParty: String = relyingParty
    ) throws(PasskeyWireError) -> PasskeyLoginOptions {
        let document: OptionsDocument<LoginOptionsBody> = try decode(data)
        let challenge = try bytes(document.options.challenge, field: "challenge")
        let party = document.options.rpId ?? ""
        guard party == expectedRelyingParty else { throw .wrongRelyingParty(party) }
        var allowed: [Data] = []
        for credential in document.options.allowCredentials ?? [] {
            allowed.append(try bytes(credential.id, field: "allowCredentials"))
        }
        return PasskeyLoginOptions(
            challengeId: document.challengeId, challenge: challenge, relyingParty: party,
            userVerification: document.options.userVerification, allowedCredentials: allowed
        )
    }

    /// Reads the registration options. Ignores the keys that the iPhone does not use.
    public static func registrationOptions(
        from data: Data,
        expectedRelyingParty: String = relyingParty
    ) throws(PasskeyWireError) -> PasskeyRegistrationOptions {
        let document: OptionsDocument<RegistrationOptionsBody> = try decode(data)
        let options = document.options
        let challenge = try bytes(options.challenge, field: "challenge")
        let userId = try bytes(options.user.id, field: "user.id")
        let party = options.rp.id ?? ""
        guard party == expectedRelyingParty else { throw .wrongRelyingParty(party) }
        return PasskeyRegistrationOptions(
            challengeId: document.challengeId, challenge: challenge, relyingParty: party, userId: userId,
            userName: options.user.name, userVerification: options.authenticatorSelection?.userVerification
        )
    }

    /// The body of `POST /auth/passkey/login/verify`, and without a label also of `POST /auth/passkey/check/verify`.
    /// A `nil` user handle leaves the key out.
    public static func loginBody(
        challengeId: String,
        deviceLabel: String?,
        credentialId: Data,
        clientDataJSON: Data,
        authenticatorData: Data,
        signature: Data,
        userHandle: Data?
    ) -> Data {
        let response = AssertionResponse(
            clientDataJSON: Base64URL.encode(clientDataJSON),
            authenticatorData: Base64URL.encode(authenticatorData),
            signature: Base64URL.encode(signature),
            userHandle: userHandle.map(Base64URL.encode)
        )
        return encode(VerifyBody(
            challengeId: challengeId, deviceLabel: nonEmpty(deviceLabel),
            response: Credential(id: Base64URL.encode(credentialId), response: response)
        ))
    }

    /// The body of `POST /auth/passkey/register/verify`.
    public static func registrationBody(
        challengeId: String,
        deviceLabel: String?,
        credentialId: Data,
        clientDataJSON: Data,
        attestationObject: Data
    ) -> Data {
        let response = AttestationResponse(
            clientDataJSON: Base64URL.encode(clientDataJSON),
            attestationObject: Base64URL.encode(attestationObject),
            transports: platformTransports
        )
        return encode(VerifyBody(
            challengeId: challengeId, deviceLabel: nonEmpty(deviceLabel),
            response: Credential(id: Base64URL.encode(credentialId), response: response)
        ))
    }

    // MARK: Documents

    private struct OptionsDocument<Options: Decodable>: Decodable {
        var challengeId: String
        var options: Options
    }

    private struct LoginOptionsBody: Decodable {
        struct Descriptor: Decodable { var id: String }

        var challenge: String
        var allowCredentials: [Descriptor]?
        var rpId: String?
        var userVerification: String?
    }

    private struct RegistrationOptionsBody: Decodable {
        struct Party: Decodable { var id: String? }
        struct User: Decodable {
            var id: String
            var name: String
        }
        struct Selection: Decodable { var userVerification: String? }

        var challenge: String
        var rp: Party
        var user: User
        var authenticatorSelection: Selection?
    }

    private struct VerifyBody<Response: Encodable>: Encodable {
        var challengeId: String
        var deviceLabel: String?
        var response: Credential<Response>
    }

    private struct Credential<Response: Encodable>: Encodable {
        struct NoExtensions: Encodable {}

        var id: String
        var rawId: String
        var type = "public-key"
        var response: Response
        var authenticatorAttachment = "platform"
        var clientExtensionResults = NoExtensions()

        init(id: String, response: Response) {
            self.id = id
            rawId = id
            self.response = response
        }
    }

    private struct AssertionResponse: Encodable {
        var clientDataJSON: String
        var authenticatorData: String
        var signature: String
        var userHandle: String?
    }

    private struct AttestationResponse: Encodable {
        var clientDataJSON: String
        var attestationObject: String
        var transports: [String]
    }

    private static func decode<Document: Decodable>(_ data: Data) throws(PasskeyWireError) -> Document {
        do {
            return try JSONDecoder().decode(Document.self, from: data)
        } catch {
            throw .malformed("options")
        }
    }

    private static func bytes(_ text: String, field: String) throws(PasskeyWireError) -> Data {
        guard let data = Base64URL.decode(text), !data.isEmpty else { throw .malformed(field) }
        return data
    }

    private static func nonEmpty(_ text: String?) -> String? {
        guard let text, !text.isEmpty else { return nil }
        return text
    }

    private static func encode(_ value: some Encodable) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)) ?? Data()
    }
}
