import Foundation
import LeveretCore
import Testing

private let line = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
private let route = WatchRouteDocument(id: "route_heath", hash: "d1783bdef45cfcee", name: "Heath loop", distanceM: 5230, polyline: line)
private let file = WatchRouteFile(routeId: "route_heath", hash: "d1783bdef45cfcee")

private func makeFolder() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("plan-\(UUID().uuidString)", isDirectory: true)
}

private func plan(_ text: String, serverMs: Int64? = nil, routes: [WatchRouteDocument] = [], files: Set<WatchRouteFile> = []) -> WatchPlanLibrary.Plan {
    WatchPlanLibrary.Plan(json: Data(text.utf8), serverMs: serverMs, routes: routes, routeFiles: files)
}

@Suite struct WatchPlanLibraryTests {
    @Test func anAcceptedPlanAndItsRoutesAreThereAtTheNextLaunch() async throws {
        let folder = makeFolder()
        let library = WatchPlanLibrary(folder: folder)
        let request = await library.startRequest()
        let change = try #require(await library.acceptAnswer(plan("A", serverMs: 10, routes: [route], files: [file]), request: request, nowMs: 50, epoch: 0))
        #expect(change.routes[file]?.name == "Heath loop")
        #expect(change.acceptedAtMs == 50)
        let next = WatchPlanLibrary(folder: folder)
        let held = next.held()
        #expect(held.plans == [Data("A".utf8)])
        #expect(held.acceptedAtMs == 50)
        #expect(held.routes[file] != nil)
        // The time of the server is there too, so an old context stays refused.
        #expect(await next.acceptContext(plan("old", serverMs: 9), contextMs: 99, epoch: 0) == nil)
    }

    @Test func aLateAnswerDoesNotReplaceANewerContext() async throws {
        let library = WatchPlanLibrary(folder: makeFolder())
        let request = await library.startRequest()
        #expect(await library.acceptContext(plan("new", serverMs: 20), contextMs: 60, epoch: 0) != nil)
        #expect(await library.acceptAnswer(plan("old", serverMs: 10), request: request, nowMs: 90, epoch: 0) == nil)
        #expect(library.held().plans == [Data("new".utf8)])
    }

    @Test func nothingOfTheAccountThatLeftComesBack() async throws {
        let folder = makeFolder()
        let library = WatchPlanLibrary(folder: folder)
        let request = await library.startRequest()
        #expect(await library.acceptContext(plan("A", routes: [route], files: [file]), contextMs: 1, epoch: 0) != nil)
        await library.clear(epoch: 1)
        #expect(library.held().plans.isEmpty)
        #expect(library.held().routes.hashes.isEmpty)
        #expect(await library.acceptAnswer(plan("A"), request: request, nowMs: 2, epoch: 0) == nil)
        let source = try write(route)
        #expect(await library.receiveRoute(at: source, metadata: try #require(file.encoded()), epoch: 0) == nil)
        #expect(!FileManager.default.fileExists(atPath: source.path))
        #expect(library.held().plans.isEmpty)
        // The clear of epoch 2 can also arrive after the first document of epoch 2.
        #expect(await library.acceptContext(plan("A2"), contextMs: 1, epoch: 2) != nil)
        await library.clear(epoch: 2)
        #expect(library.held().plans == [Data("A2".utf8)])
    }

    @Test func aRouteFileMustMatchItsMetadataAndItsSize() async throws {
        let library = WatchPlanLibrary(folder: makeFolder())
        let metadata = try #require(file.encoded())
        #expect(await library.receiveRoute(at: try write(route), metadata: metadata, epoch: 0)?.routes[file]?.distanceM == 5230)
        var other = route
        other.id = "other"
        #expect(await library.receiveRoute(at: try write(other), metadata: metadata, epoch: 0) == nil)
        var large = route
        large.name = String(repeating: "n", count: WatchRouteStore.maximumFileBytes)
        #expect(await library.receiveRoute(at: try write(large), metadata: metadata, epoch: 0) == nil)
        #expect(await library.receiveRoute(at: makeFolder(), metadata: metadata, epoch: 0) == nil)
    }

    @Test func aRoutePackFileValidatesSavesPrunesAndClears() async throws {
        let folder = makeFolder()
        let library = WatchPlanLibrary(folder: folder)
        let request = await library.startRequest()
        _ = await library.acceptAnswer(plan("A", serverMs: 10, routes: [route], files: [file]), request: request, nowMs: 50, epoch: 0)

        let packMetadata = try #require(WatchRoutePackFile(hash: route.hash, tilesetHash: "0123456789abcdef").encoded())
        let packData = makeMinimalPack(hashHex: route.hash)
        let packURL = try writeData(packData)

        let change = try #require(await library.receiveRoutePack(at: packURL, metadata: packMetadata, epoch: 0))
        #expect(change.packHashes == [route.hash])
        #expect(!FileManager.default.fileExists(atPath: packURL.path))
        #expect(library.routeStore.packData(hash: route.hash) == packData)
        #expect(WatchPlanLibrary(folder: folder).held().packHashes == [route.hash])

        // Reject invalid pack bytes and still remove the temporary file.
        let badURL = try writeData(Data("not a pack".utf8))
        #expect(await library.receiveRoutePack(at: badURL, metadata: packMetadata, epoch: 0) == nil)
        #expect(!FileManager.default.fileExists(atPath: badURL.path))

        // Reject mismatched metadata kind.
        let routeMetadata = try #require(file.encoded())
        let wrongKindURL = try writeData(packData)
        #expect(await library.receiveRoutePack(at: wrongKindURL, metadata: routeMetadata, epoch: 0) == nil)
        #expect(!FileManager.default.fileExists(atPath: wrongKindURL.path))

        // A new plan without the route prunes both the route and the pack.
        let pruned = try #require(await library.acceptContext(plan("B", serverMs: 20, routes: [], files: []), contextMs: 60, epoch: 0))
        #expect(pruned.packHashes.isEmpty)
        #expect(library.routeStore.packData(hash: route.hash) == nil)

        // A stale epoch pack is rejected and deleted.
        await library.clear(epoch: 1)
        let staleURL = try writeData(packData)
        #expect(await library.receiveRoutePack(at: staleURL, metadata: packMetadata, epoch: 0) == nil)
        #expect(!FileManager.default.fileExists(atPath: staleURL.path))
    }

    private func write(_ route: WatchRouteDocument) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        try JSONEncoder().encode(route).write(to: url)
        return url
    }

    private func writeData(_ data: Data) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).lrp")
        try data.write(to: url)
        return url
    }

    private func makeMinimalPack(hashHex: String) -> Data {
        var bytes: [UInt8] = RoutePack.magic
        bytes.append(1)
        bytes.append(0)
        bytes.append(contentsOf: [0xEE, 0x02])
        bytes.append(contentsOf: [0x70, 0xBF, 0x3A, 0x00])
        bytes.append(contentsOf: [0x20, 0x96, 0x48, 0xFF])
        bytes.append(contentsOf: [0x50, 0xC3, 0x00, 0x00])
        bytes.append(contentsOf: [0x80, 0x38, 0x01, 0x00])
        let chars = Array(hashHex.utf8)
        for index in stride(from: 0, to: 16, by: 2) {
            let hi = chars[index] <= 57 ? chars[index] - 48 : chars[index] - 87
            let lo = chars[index + 1] <= 57 ? chars[index + 1] - 48 : chars[index + 1] - 87
            bytes.append((hi << 4) | lo)
        }
        bytes.append(contentsOf: [0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF])
        bytes.append(0)
        return Data(bytes)
    }
}
