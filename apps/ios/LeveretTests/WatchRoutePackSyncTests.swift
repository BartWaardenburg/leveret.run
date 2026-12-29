import Foundation
import LeveretCore
import LeveretDevice
import Testing
@testable import Leveret

@MainActor
@Suite struct WatchRoutePackSyncTests {
    private static let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

    private static func makePack(routeHash: String, tilesetHash: String) -> Data {
        var bytes: [UInt8] = RoutePack.magic
        bytes.append(1) // version
        bytes.append(0) // flags
        bytes.append(contentsOf: [0xEE, 0x02]) // bufferM = 750
        bytes.append(contentsOf: [0x70, 0xBF, 0x3A, 0x00]) // originLat
        bytes.append(contentsOf: [0x20, 0x96, 0x48, 0xFF]) // originLon
        bytes.append(contentsOf: [0x50, 0xC3, 0x00, 0x00]) // extentLat
        bytes.append(contentsOf: [0x80, 0x38, 0x01, 0x00]) // extentLon
        appendHex(routeHash, to: &bytes)
        appendHex(tilesetHash, to: &bytes)
        bytes.append(0) // layerCount = 0
        return Data(bytes)
    }

    private static func appendHex(_ hex: String, to bytes: inout [UInt8]) {
        let chars = Array(hex.utf8)
        for index in stride(from: 0, to: 16, by: 2) {
            let hi = chars[index] <= 57 ? chars[index] - 48 : chars[index] - 87
            let lo = chars[index + 1] <= 57 ? chars[index + 1] - 48 : chars[index + 1] - 87
            bytes.append((hi << 4) | lo)
        }
    }

    private func sendWatchStatus(
        _ pair: FakeWatchLinkPair,
        owner: String? = "a",
        routeHashes: [String]?,
        routePackHashes: [String]?
    ) throws {
        let status = WatchLinkStatus(
            ownerId: owner,
            needsCredential: false,
            heldRunIds: ["sr.alpha-wed.1"],
            heldGeneratedAtMs: owner == nil ? nil : Self.nowMs,
            pendingUploads: 0,
            appliedSettingsSeq: 1,
            deviceLabel: "Watch",
            generatedAtMs: Self.nowMs + 1000,
            routeHashes: routeHashes,
            preparedRunSetIds: ["sr.alpha-wed.1"],
            routePackHashes: routePackHashes
        )
        try pair.watch.updateContext(try #require(WatchLinkEnvelope.encode(.status(status))))
    }

    private func startedPackTransfers(_ pair: FakeWatchLinkPair) -> [String] {
        pair.phone.startedTransfers.filter { $0.hasPrefix("pack-") }
    }

    private func setUpRoutePack(_ server: FakeServer, tilesetId: String) throws -> (hash: String, key: String) {
        let route = try #require(server.accounts["a"]?.routes.first)
        let routeHash = WatchRouteDocument.hash(of: route.polyline)
        let tilesetHash = RoutePack.tilesetHash(of: tilesetId)
        server.accounts["a"]?.routeHashes[route.id] = routeHash
        server.accounts["a"]?.mapTilesetId = tilesetId
        server.accounts["a"]?.routePacks[route.id] = (
            Self.makePack(routeHash: routeHash, tilesetHash: tilesetHash),
            "\"\(routeHash)-\(tilesetHash)-1\""
        )
        return (routeHash, "GET /routes/\(route.id)/pack")
    }

    private func receivedPacks(_ pair: FakeWatchLinkPair) -> [(WatchRoutePackFile, Data)] {
        pair.watch.drain().compactMap { event in
            guard case let .file(url, metadata) = event,
                  let packFile = WatchRoutePackFile.decode(metadata),
                  let data = try? Data(contentsOf: url)
            else { return nil }
            return (packFile, data)
        }
    }

    private func receivedRoutes(_ pair: FakeWatchLinkPair) -> [WatchRouteFile] {
        pair.watch.drain().compactMap { event in
            guard case let .file(_, metadata) = event else { return nil }
            return WatchRouteFile.decode(metadata)
        }
    }

    /// Older watch builds report `routePackHashes == nil` and must receive no pack transfers.
    @Test func olderWatchWithoutPackHashesReceivesNoPack() async throws {
        try await withPhone { phone, server in
            let route = try #require(server.accounts["a"]?.routes.first)
            let routeHash = WatchRouteDocument.hash(of: route.polyline)
            let tilesetHash = RoutePack.tilesetHash(of: "tiles-1")
            let packData = Self.makePack(routeHash: routeHash, tilesetHash: tilesetHash)
            server.accounts["a"]?.routeHashes[route.id] = routeHash
            server.accounts["a"]?.routePacks[route.id] = (packData, "\"\(routeHash)-\(tilesetHash)-1\"")

            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let link = PhoneWatchLink(
                session: pair.phone,
                packCacheDirectory: phone.folder.appendingPathComponent("route-packs")
            )
            let bridges = TestBridges(link, to: phone.model)
            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            _ = pair.watch.drain()

            try sendWatchStatus(pair, routeHashes: [routeHash], routePackHashes: nil)
            try await eventually("status received") { phone.model.watchLink.status?.routeHashes == [routeHash] }
            try await Task.sleep(for: .milliseconds(50))

            #expect(server.count("GET /routes/\(route.id)/pack") == 0)
            #expect(receivedPacks(pair).isEmpty)
            withExtendedLifetime(bridges) {}
        }
    }

    /// Route file goes first; pack fetches and transfers only after the watch reports the route hash.
    @Test func packWaitsForRouteHashThenFetchesCachesAndTransfers() async throws {
        try await withPhone { phone, server in
            let route = try #require(server.accounts["a"]?.routes.first)
            let routeHash = WatchRouteDocument.hash(of: route.polyline)
            let tilesetHash = RoutePack.tilesetHash(of: "tiles-1")
            let packData = Self.makePack(routeHash: routeHash, tilesetHash: tilesetHash)
            server.accounts["a"]?.routeHashes[route.id] = routeHash
            server.accounts["a"]?.routePacks[route.id] = (packData, "\"\(routeHash)-\(tilesetHash)-1\"")

            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let cacheDir = phone.folder.appendingPathComponent("route-packs")
            let link = PhoneWatchLink(session: pair.phone, packCacheDirectory: cacheDir)
            let bridges = TestBridges(link, to: phone.model)
            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            _ = pair.watch.drain()

            // Watch reports empty routeHashes and empty routePackHashes: phone sends route only, no pack.
            try sendWatchStatus(pair, routeHashes: [], routePackHashes: [])
            var transferredRoutes: [WatchRouteFile] = []
            try await eventually("route transfer") {
                transferredRoutes.append(contentsOf: receivedRoutes(pair))
                return transferredRoutes.contains { $0.hash == routeHash }
            }
            #expect(server.count("GET /routes/\(route.id)/pack") == 0)

            // Watch now reports routeHash in routeHashes, still empty routePackHashes: phone fetches and transfers pack.
            try sendWatchStatus(pair, routeHashes: [routeHash], routePackHashes: [])
            var transferredPacks: [(WatchRoutePackFile, Data)] = []
            try await eventually("pack transfer") {
                transferredPacks.append(contentsOf: receivedPacks(pair))
                return !transferredPacks.isEmpty
            }

            let first = try #require(transferredPacks.first)
            #expect(first.0 == WatchRoutePackFile(hash: routeHash, tilesetHash: tilesetHash))
            #expect(first.1 == packData)
            #expect(server.count("GET /routes/\(route.id)/pack") == 1)
            #expect(RoutePackCache(directory: cacheDir).load(hash: routeHash, tilesetHash: tilesetHash)?.data == packData)

            // If the watch loses the pack after reporting it, phone resends from local cache without refetching.
            try sendWatchStatus(pair, routeHashes: [routeHash], routePackHashes: [routeHash])
            try await eventually("watch reported pack") { phone.model.watchLink.status?.routePackHashes == [routeHash] }
            try sendWatchStatus(pair, routeHashes: [routeHash], routePackHashes: [])
            transferredPacks = []
            try await eventually("cached pack retransfer") {
                transferredPacks.append(contentsOf: receivedPacks(pair))
                return !transferredPacks.isEmpty
            }
            #expect(server.count("GET /routes/\(route.id)/pack") == 1)
            withExtendedLifetime(bridges) {}
        }
    }

    /// A 204 response is not an error and records a 24 hour marker so repeated status updates do not refetch.
    @Test func emptyPack204RecordsMarkerWithoutError() async throws {
        try await withPhone { phone, server in
            let route = try #require(server.accounts["a"]?.routes.first)
            let routeHash = WatchRouteDocument.hash(of: route.polyline)
            server.accounts["a"]?.routeHashes[route.id] = routeHash
            // Leave routePacks empty so server responds 204.

            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let cacheDir = phone.folder.appendingPathComponent("route-packs")
            let link = PhoneWatchLink(session: pair.phone, packCacheDirectory: cacheDir)
            let bridges = TestBridges(link, to: phone.model)
            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            _ = pair.watch.drain()

            try sendWatchStatus(pair, routeHashes: [routeHash], routePackHashes: [])
            try await eventually("204 request completed") {
                server.count("GET /routes/\(route.id)/pack") == 1
                    && RoutePackCache(directory: cacheDir).isMarkedEmpty(
                        hash: routeHash,
                        tilesetKey: RoutePack.tilesetHash(of: "tiles-1"),
                        nowMs: Int64(Date().timeIntervalSince1970 * 1000)
                    )
            }
            #expect(receivedPacks(pair).isEmpty)
            #expect(phone.model.watchLink.message == nil)

            // A follow-up status update skips fetching because the 24h marker is present.
            try sendWatchStatus(pair, routeHashes: [routeHash], routePackHashes: [])
            try await Task.sleep(for: .milliseconds(50))
            #expect(server.count("GET /routes/\(route.id)/pack") == 1)
            withExtendedLifetime(bridges) {}
        }
    }

    /// PhoneAPI forwards `If-None-Match` and returns `.notModified` on 304 and `.empty` on 204.
    @Test func phoneAPIRoutePackHandles200And304And204() async throws {
        try await withPhone { phone, server in
            let route = try #require(server.accounts["a"]?.routes.first)
            let routeHash = WatchRouteDocument.hash(of: route.polyline)
            let tilesetHash = RoutePack.tilesetHash(of: "tiles-1")
            let packData = Self.makePack(routeHash: routeHash, tilesetHash: tilesetHash)
            let etag = "\"\(routeHash)-\(tilesetHash)-1\""

            await phone.signIn(as: "a")
            let api = try #require(phone.model.api)

            // 204 when no pack exists.
            #expect(try await api.routePack(id: route.id) == .empty)

            // 200 when pack exists.
            server.accounts["a"]?.routePacks[route.id] = (packData, etag)
            #expect(try await api.routePack(id: route.id) == .pack(packData, etag: etag))

            // 304 when If-None-Match matches.
            #expect(try await api.routePack(id: route.id, ifNoneMatch: etag) == .notModified(etag: etag))
        }
    }

    /// Tileset rotation reaches the watch both in the same session and after an app relaunch.
    @Test(arguments: [false, true])
    func tilesetRotationReachesWatch(relaunch: Bool) async throws {
        try await withPhone { phone, server in
            let (hash, key) = try setUpRoutePack(server, tilesetId: "tiles-1")
            let dir = phone.folder.appendingPathComponent("route-packs")
            var pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox1"))
            var link = PhoneWatchLink(session: pair.phone, packCacheDirectory: dir)
            var bridges = TestBridges(link, to: phone.model)

            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [])
            try await eventually("first pack") { startedPackTransfers(pair).count == 1 }
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [hash])
            try await Task.sleep(for: .milliseconds(100))

            if relaunch {
                pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox2"))
                link = PhoneWatchLink(session: pair.phone, packCacheDirectory: dir)
                bridges = TestBridges(link, to: phone.model)
                link.start(model: phone.model)
                pair.watch.activate()
                try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [hash])
                try await Task.sleep(for: .milliseconds(100))
            }

            let before = server.count(key)
            _ = try setUpRoutePack(server, tilesetId: "tiles-2")
            await phone.model.loadOfflinePacks()
            #expect(phone.model.mapManifest?.tilesetId == "tiles-2")
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [hash])
            try await eventually("rotated pack fetch") { server.count(key) == before + 1 }
            withExtendedLifetime(bridges) {}
        }
    }

    /// A failed tileset refresh transfer retries on the next status because the new tileset was not delivered.
    @Test func failedRefreshTransferRetriesUntilDelivered() async throws {
        try await withPhone { phone, server in
            let (hash, _) = try setUpRoutePack(server, tilesetId: "tiles-1")
            let dir = phone.folder.appendingPathComponent("route-packs")
            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let link = PhoneWatchLink(session: pair.phone, packCacheDirectory: dir)
            let bridges = TestBridges(link, to: phone.model)

            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [])
            try await eventually("first pack") { startedPackTransfers(pair).count == 1 }
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [hash])
            try await Task.sleep(for: .milliseconds(100))

            pair.phone.holdsDelivery = true
            _ = try setUpRoutePack(server, tilesetId: "tiles-2")
            await phone.model.loadOfflinePacks()
            try await eventually("refresh transfer") { startedPackTransfers(pair).count == 2 }

            // Removing the staged transfer file forces the held delivery to fail.
            try FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent("watch-route-packs"))
            pair.phone.holdsDelivery = false
            pair.phone.release()
            try await Task.sleep(for: .milliseconds(150))

            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [hash])
            try await eventually("retry transfer") { startedPackTransfers(pair).count == 3 }
            withExtendedLifetime(bridges) {}
        }
    }

    /// A 204 empty marker survives relaunch for the same account so no duplicate request fires.
    @Test func emptyMarkerSurvivesRelaunch() async throws {
        try await withPhone { phone, server in
            let (hash, key) = try setUpRoutePack(server, tilesetId: "tiles-1")
            server.accounts["a"]?.routePacks = [:]
            let dir = phone.folder.appendingPathComponent("route-packs")
            var pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox1"))
            var link = PhoneWatchLink(session: pair.phone, packCacheDirectory: dir)
            var bridges = TestBridges(link, to: phone.model)

            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [])
            try await eventually("204 request") { server.count(key) == 1 }
            try await Task.sleep(for: .milliseconds(100))

            pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox2"))
            link = PhoneWatchLink(session: pair.phone, packCacheDirectory: dir)
            bridges = TestBridges(link, to: phone.model)
            link.start(model: phone.model)
            pair.watch.activate()
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [])
            try await Task.sleep(for: .milliseconds(200))
            #expect(server.count(key) == 1)
            withExtendedLifetime(bridges) {}
        }
    }

    /// Queued pack transfers are cancelled when the watch switches owner or unpairs.
    @Test func queuedPackIsCancelledWhenWatchChangesOwner() async throws {
        try await withPhone { phone, server in
            let (hash, _) = try setUpRoutePack(server, tilesetId: "tiles-1")
            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let link = PhoneWatchLink(session: pair.phone, packCacheDirectory: phone.folder.appendingPathComponent("route-packs"))
            let bridges = TestBridges(link, to: phone.model)

            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            pair.phone.holdsDelivery = true
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [])
            try await eventually("queued pack") { startedPackTransfers(pair).count == 1 }

            let transferId = try #require(startedPackTransfers(pair).first)
            try sendWatchStatus(pair, owner: "b", routeHashes: [], routePackHashes: [])
            try await eventually("pack cancelled") { pair.phone.cancelledTransfers.contains(transferId) }
            withExtendedLifetime(bridges) {}
        }
    }

    /// Signing out clears the phone pack cache so no private route pack remains on disk.
    @Test func signOutClearsPackCache() async throws {
        try await withPhone { phone, server in
            let (hash, _) = try setUpRoutePack(server, tilesetId: "tiles-1")
            let dir = phone.folder.appendingPathComponent("route-packs")
            let pair = FakeWatchLinkPair(inbox: phone.folder.appendingPathComponent("inbox"))
            let link = PhoneWatchLink(session: pair.phone, packCacheDirectory: dir)
            let bridges = TestBridges(link, to: phone.model)

            await phone.signIn(as: "a")
            link.start(model: phone.model)
            pair.watch.activate()
            try sendWatchStatus(pair, routeHashes: [hash], routePackHashes: [])
            try await eventually("pack cached") { RoutePackCache(directory: dir).load(hash: hash) != nil }

            phone.model.signOut()
            try await eventually("cache cleared") { RoutePackCache(directory: dir).load(hash: hash) == nil }
            withExtendedLifetime(bridges) {}
        }
    }
}
