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

    @Test func pruneKeepsTheNamedRoutesAndRemoveAllLeavesNone() {
        let store = makeStore()
        var other = heath
        other.id = "route_other"
        #expect(store.save(heath) && store.save(other))
        store.prune(keeping: [WatchRouteFile(routeId: "route_other", hash: lineHash)])
        #expect(store.routes().map(\.id) == ["route_other"])
        store.removeAll()
        #expect(store.routes().isEmpty)
    }
}
