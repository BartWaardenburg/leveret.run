import Foundation
import LeveretCore
import Testing

// MARK: Base64URL

@Test func base64URLHasNoPaddingAndUsesTheURLAlphabet() {
    let data = Data([0xFB, 0xFF, 0xBF, 0x01])
    #expect(Base64URL.encode(data) == "-_-_AQ")
    #expect(Base64URL.encode(Data()) == "")
}

@Test func base64URLDecodesBothAlphabetsWithAndWithoutPadding() {
    let data = Data([0xFB, 0xFF, 0xBF, 0x01])
    #expect(Base64URL.decode("-_-_AQ") == data)
    #expect(Base64URL.decode("+/+/AQ==") == data)
    #expect(Base64URL.decode("+/+/AQ") == data)
    #expect(Base64URL.decode("abcde") == nil)
    #expect(Base64URL.decode("!!!!") == nil)
}

@Test func base64URLRoundTripsEachLength() {
    for count in 0..<40 {
        let data = Data((0..<count).map { UInt8(($0 * 37 + 11) % 256) })
        #expect(Base64URL.decode(Base64URL.encode(data)) == data)
    }
}

// MARK: Options in the form of @simplewebauthn/server

private let loginOptionsFixture = Data("""
{"challengeId":"ch_login_1","options":{"rpId":"leveret.run","challenge":"3q2-7w","timeout":60000,\
"userVerification":"preferred","allowCredentials":[]}}
""".utf8)

private let registrationOptionsFixture = Data("""
{"challengeId":"ch_reg_1","options":{"challenge":"AQIDBA","rp":{"name":"Leveret","id":"leveret.run"},\
"user":{"id":"dXNlcl8xMjM","name":"iPhone","displayName":"iPhone"},"pubKeyCredParams":[{"alg":-8,"type":"public-key"},\
{"alg":-7,"type":"public-key"},{"alg":-257,"type":"public-key"}],"timeout":60000,"attestation":"none",\
"excludeCredentials":[],"authenticatorSelection":{"residentKey":"preferred","userVerification":"preferred",\
"requireResidentKey":false},"extensions":{"credProps":true},"hints":[]}}
""".utf8)

@Test func loginOptionsGiveTheChallengeAndTheRelyingParty() throws {
    let options = try PasskeyWire.loginOptions(from: loginOptionsFixture)
    #expect(options.challengeId == "ch_login_1")
    #expect(options.challenge == Data([0xDE, 0xAD, 0xBE, 0xEF]))
    #expect(options.relyingParty == "leveret.run")
    #expect(options.userVerification == "preferred")
}

@Test func registrationOptionsGiveTheUserHandle() throws {
    let options = try PasskeyWire.registrationOptions(from: registrationOptionsFixture)
    #expect(options.challengeId == "ch_reg_1")
    #expect(options.challenge == Data([1, 2, 3, 4]))
    #expect(options.userId == Data("user_123".utf8))
    #expect(options.userName == "iPhone")
    #expect(options.relyingParty == "leveret.run")
    #expect(options.userVerification == "preferred")
}

@Test func optionsOfAnotherRelyingPartyStopTheFlow() {
    let other = Data("""
    {"challengeId":"c","options":{"rpId":"localhost","challenge":"AQID"}}
    """.utf8)
    #expect(throws: PasskeyWireError.wrongRelyingParty("localhost")) { try PasskeyWire.loginOptions(from: other) }
    #expect(PasskeyWireError.wrongRelyingParty("localhost").message == "This server does not support passkeys on iPhone.")
    let missing = Data("""
    {"challengeId":"c","options":{"challenge":"AQID"}}
    """.utf8)
    #expect(throws: PasskeyWireError.wrongRelyingParty("")) { try PasskeyWire.loginOptions(from: missing) }
}

@Test func checkOptionsNameThePasskeysOfTheAccount() throws {
    let options = try PasskeyWire.loginOptions(from: Data("""
    {"challengeId":"ch_check_1","options":{"rpId":"leveret.run","challenge":"3q2-7w","userVerification":"required",\
    "allowCredentials":[{"id":"AQID","type":"public-key","transports":["internal"]},{"id":"-_8","type":"public-key"}]}}
    """.utf8))
    #expect(options.allowedCredentials == [Data([1, 2, 3]), Data([0xFB, 0xFF])])
    #expect(options.userVerification == "required")
    #expect(try PasskeyWire.loginOptions(from: loginOptionsFixture).allowedCredentials.isEmpty)
    #expect(try PasskeyWire.loginOptions(from: Data("""
    {"challengeId":"c","options":{"rpId":"leveret.run","challenge":"AQID"}}
    """.utf8)).allowedCredentials.isEmpty)
}

/// A dropped identifier could leave the list empty, and an empty list allows each passkey of the iPhone.
@Test func aDamagedPasskeyIdentifierStopsTheFlow() {
    let options = Data("""
    {"challengeId":"c","options":{"rpId":"leveret.run","challenge":"AQID","allowCredentials":[{"id":"!","type":"public-key"}]}}
    """.utf8)
    #expect(throws: PasskeyWireError.malformed("allowCredentials")) { try PasskeyWire.loginOptions(from: options) }
}

@Test func damagedOptionsAreMalformed() {
    #expect(throws: PasskeyWireError.self) { try PasskeyWire.loginOptions(from: Data("not json".utf8)) }
    let emptyChallenge = Data("""
    {"challengeId":"c","options":{"rpId":"leveret.run","challenge":""}}
    """.utf8)
    #expect(throws: PasskeyWireError.malformed("challenge")) { try PasskeyWire.loginOptions(from: emptyChallenge) }
}

// MARK: Credential bodies

private func object(_ data: Data) throws -> [String: Any] {
    let value = try JSONSerialization.jsonObject(with: data)
    return try #require(value as? [String: Any])
}

@Test func theLoginBodyHasTheFieldsOfAnAuthenticationResponse() throws {
    let body = PasskeyWire.loginBody(
        challengeId: "ch_login_1", deviceLabel: "iPhone", credentialId: Data([1, 2, 3]),
        clientDataJSON: Data("{\"type\":\"webauthn.get\"}".utf8), authenticatorData: Data([9, 9]),
        signature: Data([0xFF, 0xEE]), userHandle: Data("user_123".utf8)
    )
    let root = try object(body)
    #expect(root["challengeId"] as? String == "ch_login_1")
    #expect(root["deviceLabel"] as? String == "iPhone")
    let credential = try #require(root["response"] as? [String: Any])
    #expect(credential["id"] as? String == "AQID")
    #expect(credential["rawId"] as? String == "AQID")
    #expect(credential["type"] as? String == "public-key")
    #expect(credential["authenticatorAttachment"] as? String == "platform")
    #expect((credential["clientExtensionResults"] as? [String: Any])?.isEmpty == true)
    let response = try #require(credential["response"] as? [String: Any])
    #expect(response["clientDataJSON"] as? String == Base64URL.encode(Data("{\"type\":\"webauthn.get\"}".utf8)))
    #expect(response["authenticatorData"] as? String == "CQk")
    #expect(response["signature"] as? String == "_-4")
    #expect(response["userHandle"] as? String == "dXNlcl8xMjM")
    #expect(Set(response.keys) == ["clientDataJSON", "authenticatorData", "signature", "userHandle"])
}

@Test func theLoginBodyLeavesOutAMissingUserHandleAndLabel() throws {
    let body = PasskeyWire.loginBody(
        challengeId: "c", deviceLabel: "", credentialId: Data([1]), clientDataJSON: Data([2]),
        authenticatorData: Data([3]), signature: Data([4]), userHandle: nil
    )
    let root = try object(body)
    #expect(root["deviceLabel"] == nil)
    let credential = try #require(root["response"] as? [String: Any])
    let response = try #require(credential["response"] as? [String: Any])
    #expect(response["userHandle"] == nil)
}

@Test func theRegistrationBodyHasTheFieldsOfARegistrationResponse() throws {
    let body = PasskeyWire.registrationBody(
        challengeId: "ch_reg_1", deviceLabel: "iPhone", credentialId: Data([0xFB, 0xFF]),
        clientDataJSON: Data([1]), attestationObject: Data([0xA3, 0x63])
    )
    let root = try object(body)
    #expect(root["challengeId"] as? String == "ch_reg_1")
    let credential = try #require(root["response"] as? [String: Any])
    #expect(credential["id"] as? String == "-_8")
    #expect(credential["rawId"] as? String == "-_8")
    #expect(credential["type"] as? String == "public-key")
    let response = try #require(credential["response"] as? [String: Any])
    #expect(response["clientDataJSON"] as? String == "AQ")
    #expect(response["attestationObject"] as? String == "o2M")
    #expect(response["transports"] as? [String] == ["internal", "hybrid"])
    #expect(response["signature"] == nil)
}

// MARK: Stored session

@Test func aStoredSessionRoundTrips() {
    let session = StoredSession(token: "tok", userId: "u1", deviceId: "d1", expiresAtMs: 42, method: .passkey)
    #expect(StoredSession.decode(session.encoded()) == session)
}

@Test func aBareTokenOfAnOlderBuildReadsAsManual() {
    let session = StoredSession.decode(Data("legacy-token\n".utf8))
    #expect(session == StoredSession(token: "legacy-token", method: .manual))
    #expect(StoredSession.decode(Data()) == nil)
    #expect(StoredSession.decode(Data("{broken".utf8)) == nil)
}

@Test func anIdentifiedSessionKeepsTheTokenAndTheMethod() {
    let manual = StoredSession(token: "tok", method: .manual)
    let identified = manual.identified(userId: "u1", deviceId: "d1", expiresAtMs: nil)
    #expect(identified.token == "tok")
    #expect(identified.method == .manual)
    #expect(identified.userId == "u1")
    #expect(identified.deviceId == "d1")
    #expect(identified.expiresAtMs == nil)
}
