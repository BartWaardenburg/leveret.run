import Foundation
import LeveretCore
import Testing

private func makeCache() -> RoutePackCache {
    RoutePackCache(directory: FileManager.default.temporaryDirectory.appendingPathComponent("pack-cache-\(UUID().uuidString)"))
}

private func makePack(routeHash: String, tilesetHash: String) -> Data {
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

private func appendHex(_ hex: String, to bytes: inout [UInt8]) {
    let chars = Array(hex.utf8)
    for index in stride(from: 0, to: 16, by: 2) {
        let hi = chars[index] <= 57 ? chars[index] - 48 : chars[index] - 87
        let lo = chars[index + 1] <= 57 ? chars[index + 1] - 48 : chars[index + 1] - 87
        bytes.append((hi << 4) | lo)
    }
}

private let routeHashA = "d1783bdef45cfcee"
private let routeHashB = "0f1e2d3c4b5a6978"
private let tilesetA = RoutePack.tilesetHash(of: "tiles-1")
private let tilesetB = RoutePack.tilesetHash(of: "tiles-2")

@Suite struct RoutePackCacheTests {
    @Test func savesLoadsAndReplacesPackAcrossTilesetChanges() throws {
        let cache = makeCache()
        defer { cache.removeAll() }

        let packA = makePack(routeHash: routeHashA, tilesetHash: tilesetA)
        let savedA = try #require(cache.save(packA, hash: routeHashA, etag: "\"\(routeHashA)-\(tilesetA)-1\""))
        #expect(savedA.tilesetHash == tilesetA)
        #expect(cache.load(hash: routeHashA, tilesetHash: tilesetA)?.data == packA)
        #expect(cache.load(hash: routeHashA, tilesetHash: tilesetB) == nil)
        #expect(cache.etag(hash: routeHashA) == "\"\(routeHashA)-\(tilesetA)-1\"")

        let packB = makePack(routeHash: routeHashA, tilesetHash: tilesetB)
        let savedB = try #require(cache.save(packB, hash: routeHashA, etag: "\"\(routeHashA)-\(tilesetB)-1\""))
        #expect(savedB.tilesetHash == tilesetB)
        #expect(cache.load(hash: routeHashA, tilesetHash: tilesetB)?.data == packB)
        #expect(cache.load(hash: routeHashA, tilesetHash: tilesetA) == nil)

        let oldPath = cache.directory.appendingPathComponent("\(routeHashA)-\(tilesetA).lrp").path
        #expect(!FileManager.default.fileExists(atPath: oldPath))
    }

    @Test func refusesInvalidOrMismatchedPacks() {
        let cache = makeCache()
        defer { cache.removeAll() }

        let packA = makePack(routeHash: routeHashA, tilesetHash: tilesetA)
        #expect(cache.save(Data("invalid".utf8), hash: routeHashA, etag: nil) == nil)
        #expect(cache.save(packA, hash: routeHashB, etag: nil) == nil)
        #expect(cache.load(hash: routeHashA) == nil)
        #expect(cache.etag(hash: routeHashA) == nil)
    }

    @Test func etagIsNilWhenCachedFileWasEvicted() throws {
        let cache = makeCache()
        defer { cache.removeAll() }

        let packA = makePack(routeHash: routeHashA, tilesetHash: tilesetA)
        #expect(cache.save(packA, hash: routeHashA, etag: "\"etag-1\"") != nil)
        #expect(cache.etag(hash: routeHashA) == "\"etag-1\"")

        let fileURL = cache.directory.appendingPathComponent("\(routeHashA)-\(tilesetA).lrp")
        try FileManager.default.removeItem(at: fileURL)
        #expect(cache.etag(hash: routeHashA) == nil)
        #expect(cache.load(hash: routeHashA) == nil)
    }

    @Test func etagIsNilWhenCachedFileIsCorrupt() throws {
        let cache = makeCache()
        defer { cache.removeAll() }

        let packA = makePack(routeHash: routeHashA, tilesetHash: tilesetA)
        #expect(cache.save(packA, hash: routeHashA, etag: "\"etag-1\"") != nil)
        #expect(cache.etag(hash: routeHashA) == "\"etag-1\"")

        let fileURL = cache.directory.appendingPathComponent("\(routeHashA)-\(tilesetA).lrp")
        try Data("corrupted bytes".utf8).write(to: fileURL)
        #expect(cache.etag(hash: routeHashA) == nil)
        #expect(cache.load(hash: routeHashA) == nil)
    }

    @Test func ensureOwnerPreservesSameAccountAndClearsOnSwitchOrSignOut() {
        let cache = makeCache()
        defer { cache.removeAll() }

        cache.ensureOwner("user-a")
        let packA = makePack(routeHash: routeHashA, tilesetHash: tilesetA)
        #expect(cache.save(packA, hash: routeHashA, etag: "\"etag-a\"") != nil)
        cache.markDelivered(hash: routeHashA, tilesetHash: tilesetA)
        cache.markEmpty(hash: routeHashB, tilesetKey: tilesetA, nowMs: 1_000)

        // Same owner across relaunch preserves pack, delivered tileset, and empty marker.
        cache.ensureOwner("user-a")
        #expect(cache.load(hash: routeHashA, tilesetHash: tilesetA)?.data == packA)
        #expect(cache.deliveredTileset(hash: routeHashA) == tilesetA)
        #expect(cache.isMarkedEmpty(hash: routeHashB, tilesetKey: tilesetA, nowMs: 2_000))

        // Different owner clears everything.
        cache.ensureOwner("user-b")
        #expect(cache.load(hash: routeHashA) == nil)
        #expect(cache.deliveredTileset(hash: routeHashA) == nil)
        #expect(!cache.isMarkedEmpty(hash: routeHashB, tilesetKey: tilesetA, nowMs: 2_000))

        // Sign-out clears everything.
        #expect(cache.save(packA, hash: routeHashA, etag: "\"etag-b\"") != nil)
        cache.ensureOwner(nil)
        #expect(cache.load(hash: routeHashA) == nil)
    }

    @Test func deliveredTilesetClearsAndPrunes() {
        let cache = makeCache()
        defer { cache.removeAll() }

        cache.markDelivered(hash: routeHashA, tilesetHash: tilesetA)
        cache.markDelivered(hash: routeHashB, tilesetHash: tilesetA)
        #expect(cache.deliveredTileset(hash: routeHashA) == tilesetA)

        cache.prune(keeping: [routeHashA])
        #expect(cache.deliveredTileset(hash: routeHashA) == tilesetA)
        #expect(cache.deliveredTileset(hash: routeHashB) == nil)

        cache.clearDelivered()
        #expect(cache.deliveredTileset(hash: routeHashA) == nil)
    }

    @Test func emptyMarkerExpiresAfterTwentyFourHoursOrClockMoveBack() {
        let cache = makeCache()
        defer { cache.removeAll() }

        let start: Int64 = 1_000_000
        cache.markEmpty(hash: routeHashA, tilesetKey: tilesetA, nowMs: start)
        #expect(cache.isMarkedEmpty(hash: routeHashA, tilesetKey: tilesetA, nowMs: start))
        #expect(cache.isMarkedEmpty(hash: routeHashA, tilesetKey: tilesetA, nowMs: start + RoutePackCache.emptyMarkerTTLMs - 1))
        #expect(!cache.isMarkedEmpty(hash: routeHashA, tilesetKey: tilesetA, nowMs: start + RoutePackCache.emptyMarkerTTLMs))
        #expect(!cache.isMarkedEmpty(hash: routeHashA, tilesetKey: tilesetB, nowMs: start))
        #expect(!cache.isMarkedEmpty(hash: routeHashA, tilesetKey: tilesetA, nowMs: start - 1))

        // Saving a valid pack clears the empty marker for that route hash.
        #expect(cache.save(makePack(routeHash: routeHashA, tilesetHash: tilesetA), hash: routeHashA, etag: nil) != nil)
        #expect(!cache.isMarkedEmpty(hash: routeHashA, tilesetKey: tilesetA, nowMs: start))
    }

    @Test func pruneRemovesDroppedHashesAndKeepsActiveOnes() {
        let cache = makeCache()
        defer { cache.removeAll() }

        let packA = makePack(routeHash: routeHashA, tilesetHash: tilesetA)
        let packB = makePack(routeHash: routeHashB, tilesetHash: tilesetA)
        #expect(cache.save(packA, hash: routeHashA, etag: nil) != nil)
        #expect(cache.save(packB, hash: routeHashB, etag: nil) != nil)

        cache.prune(keeping: [routeHashB])
        #expect(cache.load(hash: routeHashA) == nil)
        #expect(cache.load(hash: routeHashB)?.data == packB)
    }
}
