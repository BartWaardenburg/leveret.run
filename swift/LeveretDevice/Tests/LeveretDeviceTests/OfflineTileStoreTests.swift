import Foundation
import LeveretCore
import LeveretDevice
import Testing

private func temporaryRoot() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("offline-tiles-\(UUID().uuidString)", isDirectory: true)
}

private let regionId = OfflinePackPlan.regionId(routeId: "route-1")
private let tile = TileCoordinate(z: 14, x: 8414, y: 5384)
private let otherTile = TileCoordinate(z: 14, x: 8415, y: 5384)

private func manifest(name: String, tilesetId: String, changeSeq: Int = 1) -> OfflinePackManifest {
    OfflinePackManifest(
        regionId: regionId, routeId: "route-1", name: name, routeChangeSeq: changeSeq, tilesetId: tilesetId,
        bounds: GeoBounds(south: 52, west: 4, north: 53, east: 5), zoomLevels: 8...15, tileCount: 1,
        emptyTileCount: 0, byteCount: 0, labels: false, downloadedAt: Date(timeIntervalSince1970: 1_800_000_000)
    )
}

/// Every file under `root` that holds `text`.
private func files(under root: URL, containing text: String) -> [String] {
    guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) else { return [] }
    var found: [String] = []
    for case let url as URL in enumerator {
        if let data = try? Data(contentsOf: url), let body = String(data: data, encoding: .utf8), body.contains(text) {
            found.append(url.lastPathComponent)
        }
    }
    return found
}

/// Downloads one pack of one tile for `owner` and returns the generation of the session.
@discardableResult
private func downloadPack(_ store: OfflineTileStore, owner: String, name: String, tilesetId: String) async throws -> Int {
    let generation = await store.resetForSession(ownerId: owner)
    try await store.beginPartial(regionId, tilesetId: tilesetId, generation: generation)
    try await store.writeTile(Data("tile of \(tilesetId)".utf8), tile: tile, regionId: regionId, generation: generation)
    _ = try await store.commitPack(manifest(name: name, tilesetId: tilesetId), generation: generation)
    return generation
}

// MARK: Session

@Test func aTileOfAnEarlierSessionWritesNoByte() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let first = await store.resetForSession(ownerId: "owner-a")
    try await store.beginPartial(regionId, tilesetId: "tiles-1", generation: first)

    // The runner signs out while a tile response is on its way, and later signs in again.
    let signedOut = await store.resetForSession(ownerId: nil)
    #expect(signedOut > first)
    await #expect(throws: OfflineTileStoreError.staleSession) {
        try await store.writeTile(Data("late tile".utf8), tile: tile, regionId: regionId, generation: first)
    }
    let next = await store.resetForSession(ownerId: "owner-a")
    await #expect(throws: OfflineTileStoreError.staleSession) {
        try await store.writeTile(Data("late tile".utf8), tile: tile, regionId: regionId, generation: first)
    }
    await #expect(throws: OfflineTileStoreError.staleSession) {
        try await store.writeGlyph(Data("late glyph".utf8), path: "Noto Sans Regular/0-255.pbf", generation: first)
    }
    await #expect(throws: OfflineTileStoreError.staleSession) {
        try await store.beginPartial(regionId, tilesetId: "tiles-1", generation: first)
    }
    await #expect(throws: OfflineTileStoreError.staleSession) {
        _ = try await store.commitPack(manifest(name: "Late", tilesetId: "tiles-1"), generation: first)
    }

    let partial = try #require(await store.partialFolder(regionId))
    #expect(!FileManager.default.fileExists(atPath: partial.path))
    #expect(files(under: root, containing: "late").isEmpty)
    #expect(await store.isCurrent(next))
}

@Test func aTileAfterACancelWritesNoByte() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = await store.resetForSession(ownerId: "owner")
    try await store.beginPartial(regionId, tilesetId: "tiles-1", generation: generation)
    await store.discardPartial(regionId, generation: generation)

    await #expect(throws: OfflineTileStoreError.staleSession) {
        try await store.writeTile(Data("late tile".utf8), tile: tile, regionId: regionId, generation: generation)
    }
    let partial = try #require(await store.partialFolder(regionId))
    #expect(!FileManager.default.fileExists(atPath: partial.path))
}

@Test func theDemoAfterAnAbruptEndShowsNoPackOfTheEarlierAccount() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    // The account downloads a pack, and the process ends before the sign-out removes it.
    try await downloadPack(OfflineTileStore(root: root), owner: "owner-a", name: "Secret loop", tilesetId: "tiles-1")
    #expect(!files(under: root, containing: "Secret loop").isEmpty)

    // The next launch has no session, so it opens the demo.
    let relaunched = OfflineTileStore(root: root)
    #expect(await relaunched.packs(keeping: []).isEmpty)
    #expect(await relaunched.manifest(regionId) == nil)
    await relaunched.resetForSession(ownerId: nil)
    #expect(await relaunched.packs(keeping: []).isEmpty)
    #expect(files(under: root, containing: "Secret loop").isEmpty)
    #expect(await relaunched.packFolder(regionId) == nil)
}

@Test func aPackStaysForItsOwnerAndGoesForAnotherOwner() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    try await downloadPack(OfflineTileStore(root: root), owner: "owner-a", name: "Home loop", tilesetId: "tiles-1")

    let sameOwner = OfflineTileStore(root: root)
    await sameOwner.resetForSession(ownerId: "owner-a")
    #expect(await sameOwner.packs(keeping: []).map(\.name) == ["Home loop"])

    let otherOwner = OfflineTileStore(root: root)
    await otherOwner.resetForSession(ownerId: "owner-b")
    #expect(await otherOwner.packs(keeping: []).isEmpty)
    #expect(files(under: root, containing: "Home loop").isEmpty)
}

@Test func aPackThatTheSystemRefusesToRemoveShowsForNoOtherOwnerAndGoesAtTheNextStart() async throws {
    let root = temporaryRoot()
    let store = OfflineTileStore(root: root)
    try await downloadPack(store, owner: "owner-a", name: "Secret loop", tilesetId: "tiles-1")
    let pack = try #require(await store.packFolder(regionId))
    let manager = FileManager.default
    try manager.setAttributes([.posixPermissions: 0o500], ofItemAtPath: pack.path)
    defer {
        try? manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: pack.path)
        try? manager.removeItem(at: root)
    }

    await store.resetForSession(ownerId: "owner-b")
    #expect(manager.fileExists(atPath: pack.path))
    #expect(await store.packs(keeping: []).isEmpty)
    #expect(await store.manifest(regionId) == nil)
    let relaunched = OfflineTileStore(root: root)
    await relaunched.resetForSession(ownerId: "owner-b")
    #expect(await relaunched.packs(keeping: []).isEmpty)

    // The file system accepts the removal later.
    try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: pack.path)
    await OfflineTileStore(root: root).resetForSession(ownerId: "owner-b")
    #expect(files(under: root, containing: "Secret loop").isEmpty)
}

/// Puts one pack and one unfinished download directly in the root, as an earlier build stored them.
private func storeRootPacks(_ root: URL, owner: String) throws {
    let manager = FileManager.default
    let pack = root.appendingPathComponent(regionId)
    try manager.createDirectory(at: pack, withIntermediateDirectories: true)
    try manifest(name: "Home loop", tilesetId: "tiles-1").encoded().write(to: pack.appendingPathComponent("manifest.json"))
    let partial = root.appendingPathComponent("route-2.partial")
    try manager.createDirectory(at: partial, withIntermediateDirectories: true)
    try Data("tiles-1".utf8).write(to: partial.appendingPathComponent(".tileset"))
    try Data(owner.utf8).write(to: root.appendingPathComponent(".owner"))
}

@Test func thePacksOfAnEarlierBuildMoveToTheirAccountOneTime() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    try storeRootPacks(root, owner: "session-1")
    let store = OfflineTileStore(root: root)
    await store.resetForSession(ownerId: "account-a", sessionOwnerId: "session-1")
    #expect(await store.packs(keeping: ["route-2"]).map(\.name) == ["Home loop"])
    let partial = try #require(await store.partialFolder("route-2"))
    #expect(FileManager.default.fileExists(atPath: partial.path))
    #expect(try FileManager.default.contentsOfDirectory(atPath: root.path) == ["accounts"])

    let relaunched = OfflineTileStore(root: root)
    await relaunched.resetForSession(ownerId: "account-a", sessionOwnerId: "session-1")
    #expect(await relaunched.packs(keeping: []).map(\.name) == ["Home loop"])
}

@Test func thePacksOfAnEarlierBuildGoForAnotherSession() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    try storeRootPacks(root, owner: "session-1")
    let store = OfflineTileStore(root: root)
    await store.resetForSession(ownerId: "account-b", sessionOwnerId: "session-2")
    #expect(await store.packs(keeping: []).isEmpty)
    #expect(files(under: root, containing: "Home loop").isEmpty)
}

@Test func aRefusedMoveOfAnEarlierPackGoesOnAtTheNextStart() async throws {
    let root = temporaryRoot()
    let manager = FileManager.default
    defer {
        try? manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.path)
        try? manager.removeItem(at: root)
    }
    try storeRootPacks(root, owner: "session-1")
    // The root accepts no change, so no pack leaves it.
    let store = OfflineTileStore(root: root)
    try manager.setAttributes([.posixPermissions: 0o500], ofItemAtPath: root.path)
    await store.resetForSession(ownerId: "account-a", sessionOwnerId: "session-1")
    #expect(await store.packs(keeping: []).isEmpty)

    try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.path)
    await OfflineTileStore(root: root).resetForSession(ownerId: "account-a", sessionOwnerId: "session-1")
    let relaunched = OfflineTileStore(root: root)
    await relaunched.resetForSession(ownerId: "account-a", sessionOwnerId: "session-1")
    #expect(await relaunched.packs(keeping: []).map(\.name) == ["Home loop"])
}

@Test func aNamedAccountTakesThePacksAndTheRunningDownloadOfItsSession() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = try await downloadPack(store, owner: "session-1", name: "Home loop", tilesetId: "tiles-1")
    try await store.beginPartial("route-2", tilesetId: "tiles-1", generation: generation)

    await store.identify(ownerId: "account-a", sessionOwnerId: "session-1", generation: generation)
    #expect(await store.packs(keeping: ["route-2"]).map(\.name) == ["Home loop"])
    // The download goes on with its generation.
    try await store.writeTile(Data("tile".utf8), tile: tile, regionId: "route-2", generation: generation)
    #expect(await store.existing("route-2", tiles: [tile]).stored == [tile])
    #expect(try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("accounts").path) == ["account-a"])

    // An answer for an earlier session names no account.
    await store.resetForSession(ownerId: nil)
    await store.identify(ownerId: "account-a", sessionOwnerId: "session-1", generation: generation)
    #expect(await store.isCurrent(generation) == false)
    #expect(files(under: root, containing: "Home loop").isEmpty)
}

// MARK: Tileset

@Test func aDownloadOfANewTilesetNeverReusesTheTilesOfTheOldTileset() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = await store.resetForSession(ownerId: "owner")
    try await store.beginPartial(regionId, tilesetId: "tiles-1", generation: generation)
    try await store.writeTile(Data("old".utf8), tile: tile, regionId: regionId, generation: generation)
    try await store.writeTile(Data(), tile: otherTile, regionId: regionId, generation: generation)

    // A retry of the same tileset skips the tiles on disk.
    try await store.beginPartial(regionId, tilesetId: "tiles-1", generation: generation)
    let retry = await store.existing(regionId, tiles: [tile, otherTile])
    #expect(retry.stored == [tile])
    #expect(retry.empty == [otherTile])

    // The server has a new tileset, so the old tiles go.
    try await store.beginPartial(regionId, tilesetId: "tiles-2", generation: generation)
    let fresh = await store.existing(regionId, tiles: [tile, otherTile])
    #expect(fresh.stored.isEmpty)
    #expect(fresh.empty.isEmpty)
    #expect(fresh.bytes == 0)
    #expect(files(under: root, containing: "old").isEmpty)
}

@Test func aPartialFolderWithoutATilesetIsRemoved() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = await store.resetForSession(ownerId: "owner")
    let partial = try #require(await store.partialFolder(regionId))
    let url = partial.appendingPathComponent(tile.path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("unknown".utf8).write(to: url)

    try await store.beginPartial(regionId, tilesetId: "tiles-1", generation: generation)
    #expect(await store.existing(regionId, tiles: [tile]).stored.isEmpty)
}

// MARK: Commit

@Test func aFailedManifestWriteKeepsTheEarlierPack() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = try await downloadPack(store, owner: "owner", name: "Home loop", tilesetId: "tiles-1")

    try await store.beginPartial(regionId, tilesetId: "tiles-2", generation: generation)
    try await store.writeTile(Data("new".utf8), tile: tile, regionId: regionId, generation: generation)
    // A folder in the place of the manifest makes the manifest write fail.
    let partial = try #require(await store.partialFolder(regionId))
    try FileManager.default.createDirectory(at: partial.appendingPathComponent("manifest.json"), withIntermediateDirectories: true)
    await #expect(throws: OfflineTileStoreError.writeFailed) {
        _ = try await store.commitPack(manifest(name: "Home loop", tilesetId: "tiles-2", changeSeq: 2), generation: generation)
    }

    let kept = try #require(await store.manifest(regionId))
    #expect(kept.tilesetId == "tiles-1")
    #expect(kept.routeChangeSeq == 1)
    let pack = try #require(await store.packFolder(regionId))
    #expect(try Data(contentsOf: pack.appendingPathComponent(tile.path)) == Data("tile of tiles-1".utf8))
    // The new tiles stay for a retry.
    #expect(try Data(contentsOf: partial.appendingPathComponent(tile.path)) == Data("new".utf8))
}

@Test func aCommitReplacesTheEarlierPackInOneStep() async throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = try await downloadPack(store, owner: "owner", name: "Home loop", tilesetId: "tiles-1")

    try await store.beginPartial(regionId, tilesetId: "tiles-2", generation: generation)
    try await store.writeTile(Data("new".utf8), tile: tile, regionId: regionId, generation: generation)
    let saved = try await store.commitPack(manifest(name: "Home loop", tilesetId: "tiles-2", changeSeq: 2), generation: generation)

    #expect(saved.byteCount > 0)
    #expect(await store.manifest(regionId)?.tilesetId == "tiles-2")
    let pack = try #require(await store.packFolder(regionId))
    #expect(try Data(contentsOf: pack.appendingPathComponent(tile.path)) == Data("new".utf8))
    let partial = try #require(await store.partialFolder(regionId))
    #expect(!FileManager.default.fileExists(atPath: partial.path))
    #expect(await store.packs(keeping: []).count == 1)
}
