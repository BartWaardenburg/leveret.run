import Foundation
import LeveretCore
import Testing

private func makeStore() -> WatchRouteStore {
    WatchRouteStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("routes-\(UUID().uuidString)"))
}

private let line = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
private let lineHash = "d1783bdef45cfcee"
private let heath = WatchRouteDocument(id: "route_heath", hash: lineHash, name: "Heath loop", distanceM: 5230.4, polyline: line)

@Suite struct WatchRouteStoreTests {
    @Test func aRouteOfAFileReadsBackAndASecondWriteChangesNothing() throws {
        let store = makeStore()
        let data = Data(#"{"id":"route_heath","hash":"\#(lineHash)","name":"Heath loop","distanceM":5230.4,"polyline":"\#(line)","later":1}"#.utf8)
        let route = try #require(WatchRouteDocument.decode(data))
        #expect(store.save(route))
        #expect(store.load(id: "route_heath", hash: lineHash) == heath)
        let file = store.directory.appendingPathComponent("route_heath-\(lineHash).json")
        let old = Date(timeIntervalSince1970: 1000)
        try FileManager.default.setAttributes([.modificationDate: old], ofItemAtPath: file.path)
        #expect(store.save(route))
        #expect(try FileManager.default.attributesOfItem(atPath: file.path)[.modificationDate] as? Date == old)
    }

    @Test func aBrokenRouteIsRefused() {
        let store = makeStore()
        #expect(WatchRouteDocument.decode(Data("{".utf8)) == nil)
        var wrongHash = heath
        wrongHash.hash = "0000000000000000"
        #expect(!store.save(wrongHash))
        var noLine = heath
        noLine.polyline = "_"
        noLine.hash = WatchRouteDocument.hash(of: "_")
        #expect(!store.save(noLine))
        var unsafe = heath
        unsafe.id = "../outside"
        #expect(!store.save(unsafe))
        #expect(store.load(id: "../outside", hash: lineHash) == nil)
        #expect(store.routes().isEmpty)
    }

    @Test func aDamagedFileIsNotARouteAndTheNextWriteRepairsIt() throws {
        let store = makeStore()
        #expect(store.save(heath))
        let file = store.directory.appendingPathComponent("route_heath-\(lineHash).json")
        try Data("{\"id\":".utf8).write(to: file)
        #expect(store.load(id: "route_heath", hash: lineHash) == nil)
        #expect(store.routes().isEmpty)
        #expect(store.save(heath))
        #expect(store.routes() == [heath])
    }

    /// The store must not read or hash the file. A hash of 8 MiB takes more than a second in a debug build.
    @Test func aFileThatIsTooLargeCostsNoTime() throws {
        let store = makeStore()
        try FileManager.default.createDirectory(at: store.directory, withIntermediateDirectories: true)
        let huge = String(repeating: "A", count: 8 * 1024 * 1024)
        let body = Data(#"{"id":"huge","hash":"0123456789abcdef","name":"Huge","distanceM":1,"polyline":"\#(huge)"}"#.utf8)
        try body.write(to: store.directory.appendingPathComponent("huge-0123456789abcdef.json"))
        let time = ContinuousClock().measure {
            #expect(store.routes().isEmpty)
            #expect(store.load(id: "huge", hash: "0123456789abcdef") == nil)
            #expect(!store.save(WatchRouteDocument(id: "huge", hash: "0123456789abcdef", name: "Huge", distanceM: 1, polyline: huge)))
        }
        print("route file of 8 MiB: \(time)")
        #expect(time < .milliseconds(200))
    }

    @Test func aRouteWithTheLineOfAnotherRouteUsesItsFile() {
        let store = makeStore()
        #expect(store.save(heath))
        #expect(store.load(id: "route_same_line", hash: lineHash)?.polyline == line)
        store.prune(keeping: [WatchRouteFile(routeId: "route_same_line", hash: lineHash)])
        #expect(store.load(id: "route_same_line", hash: lineHash) != nil)
        #expect(store.load(id: "route_same_line", hash: "0123456789abcdef") == nil)
    }

    @Test func theIndexFindsARouteByItsFileAndThenByItsLine() {
        var renamed = heath
        renamed.id = "route_b"
        renamed.name = "Evening loop"
        let index = WatchRouteIndex([heath, renamed])
        #expect(index[WatchRouteFile(routeId: "route_b", hash: lineHash)]?.name == "Evening loop")
        #expect(index[WatchRouteFile(routeId: "route_c", hash: lineHash)]?.name == "Heath loop")
        #expect(index[WatchRouteFile(routeId: "route_heath", hash: "0123456789abcdef")] == nil)
        #expect(index.hashes == [lineHash])
    }

    @Test func pruneKeepsTheNamedLinesAndRemoveAllLeavesNone() {
        let store = makeStore()
        var other = heath
        other.id = "route_other"
        other.polyline = "_p~iF~ps|U_ulLnnqC"
        other.hash = WatchRouteDocument.hash(of: other.polyline)
        #expect(store.save(heath) && store.save(other))
        store.prune(keeping: [WatchRouteFile(routeId: "route_other", hash: other.hash)])
        #expect(store.routes().map(\.id) == ["route_other"])
        store.removeAll()
        #expect(store.routes().isEmpty)
    }

    @Test func packsSaveReadPruneAndRemoveAlongsideRoutes() throws {
        let store = makeStore()
        var other = heath
        other.id = "route_other"
        other.polyline = "_p~iF~ps|U_ulLnnqC"
        other.hash = WatchRouteDocument.hash(of: other.polyline)

        let heathPack = makeMinimalPack(hashHex: heath.hash)
        let otherPack = makeMinimalPack(hashHex: other.hash)

        #expect(store.save(heath) && store.save(other))
        #expect(store.savePack(heathPack, hash: heath.hash))
        #expect(store.savePack(otherPack, hash: other.hash))
        #expect(store.packData(hash: heath.hash) == heathPack)
        #expect(store.packData(hash: other.hash) == otherPack)
        #expect(store.packHashes() == [heath.hash, other.hash].sorted())

        // A second identical write leaves the modification date unchanged.
        let packFile = store.directory.appendingPathComponent("\(heath.hash).lrp")
        let old = Date(timeIntervalSince1970: 1000)
        try FileManager.default.setAttributes([.modificationDate: old], ofItemAtPath: packFile.path)
        #expect(store.savePack(heathPack, hash: heath.hash))
        #expect(try FileManager.default.attributesOfItem(atPath: packFile.path)[.modificationDate] as? Date == old)

        // Prune removes both the route JSON and the .lrp pack for dropped hashes.
        store.prune(keeping: [WatchRouteFile(routeId: "route_other", hash: other.hash)])
        #expect(store.packData(hash: heath.hash) == nil)
        #expect(store.packData(hash: other.hash) == otherPack)
        #expect(store.packHashes() == [other.hash])

        // removeAll clears remaining packs as well.
        store.removeAll()
        #expect(store.packData(hash: other.hash) == nil)
        #expect(store.packHashes().isEmpty)
    }

    @Test func invalidOrMismatchedPacksAreRefused() {
        let store = makeStore()
        let validForHeath = makeMinimalPack(hashHex: heath.hash)
        #expect(!store.savePack(Data("not a pack".utf8), hash: heath.hash))
        #expect(!store.savePack(validForHeath, hash: "0000000000000000"))
        #expect(!store.savePack(validForHeath, hash: "../outside"))
        #expect(store.packData(hash: heath.hash) == nil)
        #expect(store.packHashes().isEmpty)
    }
}

private func makeMinimalPack(hashHex: String) -> Data {
    var bytes: [UInt8] = RoutePack.magic
    bytes.append(1) // version
    bytes.append(0) // flags
    bytes.append(contentsOf: [0xEE, 0x02]) // bufferM = 750
    bytes.append(contentsOf: [0x70, 0xBF, 0x3A, 0x00]) // originLat
    bytes.append(contentsOf: [0x20, 0x96, 0x48, 0xFF]) // originLon
    bytes.append(contentsOf: [0x50, 0xC3, 0x00, 0x00]) // extentLat
    bytes.append(contentsOf: [0x80, 0x38, 0x01, 0x00]) // extentLon
    let chars = Array(hashHex.utf8)
    for i in stride(from: 0, to: 16, by: 2) {
        let hi = chars[i] <= 57 ? chars[i] - 48 : chars[i] - 87
        let lo = chars[i + 1] <= 57 ? chars[i + 1] - 48 : chars[i + 1] - 87
        bytes.append((hi << 4) | lo)
    }
    bytes.append(contentsOf: [0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF]) // tilesetHash
    bytes.append(0) // layerCount = 0
    return Data(bytes)
}
