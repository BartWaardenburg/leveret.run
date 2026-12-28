import Foundation
import LeveretCore
import Testing

@Test func aRouteFileRoundTripsAsFileMetadata() throws {
    let file = WatchRouteFile(routeId: "route_1", hash: "0f1e2d3c4b5a6978")
    let data = try #require(file.encoded())
    #expect(WatchRouteFile.decode(data) == file)
    #expect(String(decoding: data, as: UTF8.self).contains("\"kind\":\"route\""))
}

@Test func aRouteFileAndARecordingOfferDoNotDecodeAsEachOther() throws {
    let route = try #require(WatchRouteFile(routeId: "route_1", hash: "abc").encoded())
    #expect(RecordingRelayOffer.decode(route) == nil)
    let offer = RecordingRelayOffer(
        runId: "run-1", sha256: "abc", byteCount: 12, ownerId: "u1", title: "Easy", distanceM: 8000, durationSec: 2700,
        startedAtMs: 10, deviceLabel: "Watch"
    )
    #expect(WatchRouteFile.decode(try #require(offer.encoded())) == nil)
    #expect(WatchRouteFile.decode(Data(#"{"kind":"other","routeId":"r","hash":"h"}"#.utf8)) == nil)
}

@Test func anInstalledWatchBuildGetsNoRoute() {
    var ledger = WatchRouteLedger()
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 0).isEmpty)
    ledger.report(nil)
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 0).isEmpty)
}

@Test func eachMissingHashGoesOneTimeInOrder() {
    var ledger = WatchRouteLedger()
    ledger.report(["b"])
    #expect(ledger.hashesToSend(wanted: ["c", "a", "b", "c"], nowMs: 0) == ["c", "a"])
    #expect(ledger.isOnWatch("b"))
    #expect(!ledger.isOnWatch("a"))
}

@Test func aHashWithoutAReportGoesAgainAfterTenMinutes() {
    var ledger = WatchRouteLedger()
    ledger.report([])
    ledger.markSent("a", nowMs: 1_000)
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 1_000).isEmpty)
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 600_999).isEmpty)
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 601_000) == ["a"])
    ledger.report([])
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 2_000).isEmpty)
}

@Test func aHashThatTheWatchLostGoesAgainAtOnce() {
    var ledger = WatchRouteLedger()
    ledger.report([])
    ledger.markSent("a", nowMs: 1_000)
    ledger.report(["a"])
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 9_000_000).isEmpty)
    ledger.report([])
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 2_000) == ["a"])
}

@Test func aRoutePackFileRoundTripsAndDoesNotDecodeAsOtherFileMetadata() throws {
    let pack = WatchRoutePackFile(hash: "0f1e2d3c4b5a6978", tilesetHash: "0123456789abcdef")
    let data = try #require(pack.encoded())
    #expect(WatchRoutePackFile.decode(data) == pack)
    #expect(String(decoding: data, as: UTF8.self).contains("\"kind\":\"routePack\""))
    #expect(WatchRouteFile.decode(data) == nil)
    #expect(RecordingRelayOffer.decode(data) == nil)

    let route = try #require(WatchRouteFile(routeId: "route_1", hash: "0f1e2d3c4b5a6978").encoded())
    #expect(WatchRoutePackFile.decode(route) == nil)
    #expect(WatchRoutePackFile.decode(Data(#"{"kind":"other","hash":"h","tilesetHash":"t"}"#.utf8)) == nil)
}

@Test func aClockThatMovedBackDoesNotStopTheSend() {
    var ledger = WatchRouteLedger()
    ledger.report([])
    ledger.markSent("a", nowMs: 10_000_000)
    #expect(ledger.hashesToSend(wanted: ["a"], nowMs: 1_000) == ["a"])
}
