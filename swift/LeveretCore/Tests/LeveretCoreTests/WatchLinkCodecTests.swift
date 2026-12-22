import Foundation
import LeveretCore
import Testing

private let settings = WatchAccountSettings(
    changeSeq: 7, distanceUnit: .km, powerDisplay: "percent_cp", powerSmoothingSec: 10, autoPauseEasy: true, cpWatts: 281
)

private func preparedRuns(_ count: Int) -> Data {
    let runs = (0..<count).map { index in
        "{\"id\":\"run-\(index)\",\"name\":\"Threshold \(index)\",\"date\":\"2026-12-\(10 + index % 10)\",\"steps\":[]}"
    }
    return Data("{\"runs\":[\(runs.joined(separator: ","))]}".utf8)
}

private let everyMessage: [WatchLinkMessage] = [
    .context(WatchLinkContext(accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(2), settings: settings)),
    .credential(WatchCredentialHandoff(
        handoffId: "h1", sessionToken: "secret", userId: "u1", deviceId: "d1", apiBaseURL: "https://leveret.run/api",
        expiresAtMs: 99
    )),
    .status(WatchLinkStatus(
        ownerId: "u1", needsCredential: false, heldRunIds: ["run-1"], heldGeneratedAtMs: 5, pendingUploads: 2,
        appliedSettingsSeq: 7, deviceLabel: "Apple Watch Ultra", generatedAtMs: 6
    )),
    .status(WatchLinkStatus(
        ownerId: nil, needsCredential: true, heldRunIds: [], heldGeneratedAtMs: nil, pendingUploads: 0,
        appliedSettingsSeq: nil, deviceLabel: "Watch", generatedAtMs: 6
    )),
    .credentialResult(WatchCredentialResult(handoffId: "h1", outcome: .ownerMismatch)),
    .relayProgress(RelayProgressNote(runId: "run-1", fraction: 0.4)),
    .relayReceipt(RecordingRelayReceipt(runId: "run-1", sha256: String(repeating: "a", count: 64), outcome: .stored)),
    .relayReceipt(RecordingRelayReceipt(runId: "run-1", sha256: "b", outcome: .rejected(message: "Bad file"))),
    .relayReceipt(RecordingRelayReceipt(runId: "run-1", sha256: "b", outcome: .accountMismatch)),
]

@Test func eachMessageRoundTrips() throws {
    for message in everyMessage {
        let data = try #require(WatchLinkEnvelope.encode(message))
        #expect(WatchLinkEnvelope.decode(data) == message)
    }
}

@Test func equalMessagesGiveEqualBytes() {
    for message in everyMessage {
        #expect(WatchLinkEnvelope.encode(message) == WatchLinkEnvelope.encode(message))
    }
}

@Test func anotherVersionIsIgnored() throws {
    let data = try #require(WatchLinkEnvelope(message: everyMessage[5], version: 2).encoded())
    #expect(WatchLinkEnvelope.decode(data) == nil)
}

@Test func badJSONIsIgnored() {
    #expect(WatchLinkEnvelope.decode(Data("nope".utf8)) == nil)
    #expect(WatchLinkEnvelope.decode(Data("{\"version\":1,\"message\":{\"kind\":\"unknown\",\"body\":{}}}".utf8)) == nil)
    #expect(WatchLinkEnvelope.decode(Data("{\"version\":1,\"message\":{\"kind\":\"relayProgress\",\"body\":{}}}".utf8)) == nil)
}

@Test func theContextHoldsNoToken() throws {
    let context = WatchLinkContext(accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(1), settings: settings)
    let data = try #require(WatchLinkEnvelope.encode(.context(context)))
    let text = String(decoding: data, as: UTF8.self)
    #expect(!text.contains("token"))
    #expect(!text.contains("Token"))
}

@Test func anOfferRoundTripsAsFileMetadata() throws {
    let offer = RecordingRelayOffer(
        runId: "run-1", sha256: "abc", byteCount: 12, ownerId: "u1", title: "Easy", distanceM: 8000, durationSec: 2700,
        startedAtMs: 10, deviceLabel: "Watch"
    )
    let data = try #require(offer.encoded())
    #expect(RecordingRelayOffer.decode(data) == offer)
    #expect(RecordingRelayOffer.decode(Data("{}".utf8)) == nil)
}

@Test func aContextThatFitsStaysTheSame() {
    let context = WatchLinkContext(accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(3), settings: settings)
    #expect(context.fitted(maxBytes: 60_000) == context)
}

@Test func aLargeContextLosesRunsFromTheEnd() throws {
    let context = WatchLinkContext(accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(40), settings: settings)
    let full = try #require(WatchLinkEnvelope.encode(.context(context))).count
    let limit = full / 2
    let fitted = try #require(context.fitted(maxBytes: limit))
    #expect(try #require(WatchLinkEnvelope.encode(.context(fitted))).count <= limit)
    let object = try JSONSerialization.jsonObject(with: try #require(fitted.preparedRunsJSON))
    let runs = try #require((object as? [String: Any])?["runs"] as? [[String: Any]])
    #expect(!runs.isEmpty && runs.count < 40)
    #expect(runs.first?["id"] as? String == "run-0")
    #expect(runs.map { $0["id"] as? String } == (0..<runs.count).map { "run-\($0)" })
}

@Test func aContextWithoutRoomForRunsKeepsTheSettings() throws {
    let context = WatchLinkContext(accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(5), settings: settings)
    var bare = context
    bare.preparedRunsJSON = nil
    let bareSize = try #require(WatchLinkEnvelope.encode(.context(bare))).count
    #expect(context.fitted(maxBytes: bareSize) == bare)
    #expect(context.fitted(maxBytes: bareSize - 1) == nil)
}
