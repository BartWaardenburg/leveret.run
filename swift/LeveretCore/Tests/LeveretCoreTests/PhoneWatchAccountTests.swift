import Foundation
import LeveretCore
import Testing

@Test func thePhoneNamesNoAccountOnlyAfterASignOut() {
    func account(_ userId: String?, server: Bool, readable: Bool = true) -> PhoneWatchAccount {
        PhoneWatchAccount(userId: userId, hasStoredServer: server, canReadStorage: readable)
    }
    #expect(account("me", server: true) == .signedIn(userId: "me"))
    #expect(account("me", server: true, readable: false) == .signedIn(userId: "me"))
    #expect(account(nil, server: false) == .signedOut)
    // The phone starts, or the server did not name the account yet.
    #expect(account(nil, server: true) == .unknown)
    #expect(account("", server: true) == .unknown)
    // A locked iPhone can hide the stored address.
    #expect(account(nil, server: false, readable: false) == .unknown)
}

@Test func theContextOfASignOutHasNoAccountAndNoPlan() throws {
    let context = try #require(WatchLinkContext.signedOut.fitted(maxBytes: 60_000))
    let payload = try #require(WatchLinkEnvelope.encode(.context(context)))
    guard case let .context(received)? = WatchLinkEnvelope.decode(payload) else {
        Issue.record("The payload is not a context")
        return
    }
    #expect(received.accountId.isEmpty)
    #expect(received.preparedRunsJSON == nil && received.preparedRunSetJSON == nil)
    #expect(WatchLinkEnvelope.encode(.context(.signedOut)) == payload)
}

@Test func aRouteWaitsUntilTheWatchHasThePlanOfTheAccount() {
    func status(owner: String?, heldAt: Int64?) -> WatchLinkStatus {
        WatchLinkStatus(
            ownerId: owner, needsCredential: owner == nil, heldRunIds: [], heldGeneratedAtMs: heldAt, pendingUploads: 0,
            appliedSettingsSeq: nil, deviceLabel: "Watch", generatedAtMs: 1, routeHashes: []
        )
    }
    #expect(status(owner: "me", heldAt: 5).acceptsRoutes(of: "me"))
    #expect(!status(owner: "me", heldAt: nil).acceptsRoutes(of: "me"))
    #expect(!status(owner: "other", heldAt: 5).acceptsRoutes(of: "me"))
    #expect(!status(owner: nil, heldAt: 5).acceptsRoutes(of: nil))
}

@Test func twoRoutesWithOneLineGiveTwoFiles() throws {
    let route = #"{"id":"%","hash":"0123456789abcdef","name":"Loop","distanceM":10,"polyline":"??"}"#
    let routes = ["a", "b", "a"].map { route.replacingOccurrences(of: "%", with: $0) }.joined(separator: ",")
    let document = try #require(PreparedRunSetDocument(Data(#"{"version":2,"runs":[],"routes":[\#(routes)]}"#.utf8)))
    #expect(document.routes.map(\.metadata.routeId) == ["a", "b"])
}
