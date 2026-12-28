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

/// A week of 7 runs of 20 steps in the shape of `GET /runs/next` or `GET /prepared-runs`.
///
/// With a `letter`, each run name has 80 of these letters, which is the limit of the server, and each step
/// name is such a name with the count that the compiler adds.
private func weekOfRuns(version: Int, letter: String? = nil) throws -> Data {
    let longName = letter.map { String(repeating: $0, count: 80) }
    let steps: [[String: Any]] = (1...20).map { index in
        [
            "name": longName.map { "\($0) \(index) of 20" } ?? "Threshold interval \(index) of 20",
            "kind": "work", "end": ["type": "time", "seconds": 240],
            "target": ["type": "power", "minWatts": 294, "maxWatts": 306],
        ]
    }
    let runs: [[String: Any]] = (1...7).map { day in
        var run: [String: Any] = [
            "id": "sr.0195b6e0-7c00-7000-8000-00000000000\(day).12", "name": longName ?? "20 x 4 min threshold",
            "date": "2026-12-2\(day)", "family": "reps", "steps": steps,
        ]
        if version == 2 {
            run["scheduledRunId"] = "0195b6e0-7c00-7000-8000-00000000000\(day)"
            run["routeId"] = "route_0195b6e0-7c00-7000-8000-000000000001"
            run["routeHash"] = "0f1e2d3c4b5a6978"
            run["plannedSeconds"] = 4800
            run["plannedDistanceM"] = 18_432.5
        }
        return run
    }
    var document: [String: Any] = ["version": version, "runs": runs]
    if version == 2 {
        document["generatedAt"] = 1_798_000_000_000
        document["today"] = "2026-12-21"
        document["cpWatts"] = 300
        document["routes"] = [Any]()
    }
    return try JSONSerialization.data(withJSONObject: document, options: [.sortedKeys])
}

private func runIds(_ data: Data?) throws -> [String] {
    let object = try JSONSerialization.jsonObject(with: try #require(data)) as? [String: Any]
    return try #require(object?["runs"] as? [[String: Any]]).compactMap { $0["id"] as? String }
}

private let everyMessage: [WatchLinkMessage] = [
    .context(WatchLinkContext(accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(2), settings: settings)),
    .credential(WatchCredentialHandoff(
        handoffId: "h1", sessionToken: "secret", userId: "u1", deviceId: "d1", apiBaseURL: "https://leveret.run/api",
        expiresAtMs: 99, startedAtMs: 98
    )),
    .status(WatchLinkStatus(
        ownerId: "u1", needsCredential: false, heldRunIds: ["run-1"], heldGeneratedAtMs: 5, pendingUploads: 2,
        appliedSettingsSeq: 7, deviceLabel: "Apple Watch Ultra", generatedAtMs: 6
    )),
    .context(WatchLinkContext(
        accountId: "u1", generatedAtMs: 1, preparedRunsJSON: preparedRuns(1), preparedRunSetJSON: preparedRuns(1),
        settings: settings
    )),
    .status(WatchLinkStatus(
        ownerId: "u1", needsCredential: false, heldRunIds: ["run-1"], heldGeneratedAtMs: 5, pendingUploads: 0,
        appliedSettingsSeq: 7, deviceLabel: "Watch", generatedAtMs: 6, routeHashes: ["0f1e"], preparedRunSetIds: ["run-1"],
        routePackHashes: ["0f1e"]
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

@Test func messagesOfAnInstalledBuildDecode() throws {
    let account = #""settings":{"changeSeq":7,"distanceUnit":"km","powerDisplay":"watts","powerSmoothingSec":10,"autoPauseEasy":true}"#
    let context = #"{"version":1,"message":{"kind":"context","body":{"accountId":"u1","generatedAtMs":1,\#(account)}}}"#
    guard case let .context(decoded) = WatchLinkEnvelope.decode(Data(context.utf8)) else {
        Issue.record("The context does not decode.")
        return
    }
    #expect(decoded.preparedRunSetJSON == nil)
    #expect(decoded.settings.changeSeq == 7)

    let status = #"{"version":1,"message":{"kind":"status","body":{"needsCredential":false,"heldRunIds":["run-1"],"#
        + #""pendingUploads":0,"deviceLabel":"Watch","generatedAtMs":6}}}"#
    guard case let .status(held) = WatchLinkEnvelope.decode(Data(status.utf8)) else {
        Issue.record("The status does not decode.")
        return
    }
    #expect(held.routeHashes == nil)
    #expect(held.routePackHashes == nil)
    #expect(held.preparedRunSetIds == nil)
}

@Test func aWeekInBothDocumentsFitsInTheContext() throws {
    let context = WatchLinkContext(
        accountId: "u1", generatedAtMs: 1, preparedRunsJSON: try weekOfRuns(version: 1),
        preparedRunSetJSON: try weekOfRuns(version: 2), settings: settings
    )
    let size = try #require(WatchLinkEnvelope.encode(.context(context))).count
    print("Context with 7 runs of 20 steps in both documents: \(size) bytes")
    #expect(size < 60_000)
    #expect(context.fitted(maxBytes: 60_000) == context)
}

/// The context with both documents, and the size of its copy without version 1.
private func contextWithBothDocuments(letter: String? = nil) throws -> (context: WatchLinkContext, newOnly: Int) {
    let context = WatchLinkContext(
        accountId: "u1", generatedAtMs: 1, preparedRunsJSON: try weekOfRuns(version: 1, letter: letter),
        preparedRunSetJSON: try weekOfRuns(version: 2, letter: letter), settings: settings
    )
    var newOnly = context
    newOnly.preparedRunsJSON = nil
    return (context, try #require(WatchLinkEnvelope.encode(.context(newOnly))).count)
}

@Test func theOldDocumentGoesBeforeADayOfTheNewOne() throws {
    let (context, newOnly) = try contextWithBothDocuments()
    for limit in [newOnly, newOnly + 5000] {
        let fitted = try #require(context.fitted(maxBytes: limit))
        #expect(fitted.preparedRunsJSON == nil)
        #expect(fitted.preparedRunSetJSON == context.preparedRunSetJSON)
    }
}

@Test func theNewDocumentLosesDaysFromTheEnd() throws {
    let (context, newOnly) = try contextWithBothDocuments()
    let fitted = try #require(context.fitted(maxBytes: newOnly - 1))
    #expect(try #require(WatchLinkEnvelope.encode(.context(fitted))).count < newOnly)
    #expect(fitted.preparedRunsJSON == nil)
    #expect(try runIds(fitted.preparedRunSetJSON) == Array(runIds(context.preparedRunSetJSON).prefix(6)))
}

@Test func aContextWithoutRoomForTheNewDocumentKeepsTheSettings() throws {
    var (context, _) = try contextWithBothDocuments()
    var bare = context
    bare.preparedRunsJSON = nil
    bare.preparedRunSetJSON = nil
    let bareSize = try #require(WatchLinkEnvelope.encode(.context(bare))).count
    #expect(context.fitted(maxBytes: bareSize) == bare)
    #expect(context.fitted(maxBytes: bareSize - 1) == nil)
    context.preparedRunSetJSON = Data("not JSON".utf8)
    #expect(context.fitted(maxBytes: bareSize) == bare)
}

/// The limit of a context is in bytes and the limit of a name is in characters, so the number of days that
/// fit depends on the letters.
@Test(arguments: [(letter: "T", days: 7), (letter: "\u{8DD1}", days: 5)])
func aContextOf60000BytesKeepsTheDaysThatFit(letter: String, days: Int) throws {
    let (context, newOnly) = try contextWithBothDocuments(letter: letter)
    let fitted = try #require(context.fitted(maxBytes: 60_000))
    print("Version 2 with 80 letters of \(letter.utf8.count) bytes: \(newOnly) bytes, \(days) days fit")
    #expect(try #require(WatchLinkEnvelope.encode(.context(fitted))).count <= 60_000)
    #expect(try runIds(fitted.preparedRunSetJSON) == Array(runIds(context.preparedRunSetJSON).prefix(days)))
}
