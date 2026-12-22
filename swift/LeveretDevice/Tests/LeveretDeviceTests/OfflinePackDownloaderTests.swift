import Foundation
import LeveretCore
import LeveretDevice
import Testing

/// Answers tile requests: a stored tile for each tile except the last row, which the system refuses as on an
/// expensive network.
private final class ExpensiveNetworkProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var requests: [String: Int] = [:]

    static func count(_ path: String) -> Int { lock.withLock { requests[path] ?? 0 } }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "tiles.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        Self.lock.withLock { Self.requests[url.path, default: 0] += 1 }
        if url.path.hasSuffix("/9.mvt") {
            // The refusal comes after the other tiles, as on a path that turns expensive during the transfer.
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) {
                let reason = URLError.NetworkUnavailableReason.expensive.rawValue
                let error = URLError(.notConnectedToInternet, userInfo: [NSURLErrorNetworkUnavailableReasonKey: reason])
                self.client?.urlProtocol(self, didFailWithError: error)
            }
            return
        }
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("tile \(url.path)".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@Test func aWiFiOnlyDownloadRefusesAnExpensiveOrAConstrainedNetwork() {
    let wifiOnly = OfflinePackDownloader.configuration(wifiOnly: true)
    #expect(!wifiOnly.allowsExpensiveNetworkAccess)
    #expect(!wifiOnly.allowsConstrainedNetworkAccess)
    let any = OfflinePackDownloader.configuration(wifiOnly: false)
    #expect(any.allowsExpensiveNetworkAccess)
    #expect(any.allowsConstrainedNetworkAccess)
}

@Test func aDownloadOnAnExpensiveNetworkWaitsForWiFiAndKeepsItsTiles() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("offline-tiles-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = OfflineTileStore(root: root)
    let generation = await store.resetForSession(.account("owner"))
    let downloader = OfflinePackDownloader(store: store, protocolClasses: [ExpensiveNetworkProtocol.self])
    let stored = (0..<4).map { TileCoordinate(z: 14, x: 100, y: $0) }
    let refused = TileCoordinate(z: 14, x: 100, y: 9)
    let request = OfflinePackRequest(
        routeId: "route-wifi", name: "Wi-Fi loop", routeChangeSeq: 1, tiles: stored + [refused],
        bounds: GeoBounds(south: 52, west: 4, north: 53, east: 5), zoomLevels: 14...14,
        tileTemplate: "https://tiles.test/tiles/{z}/{x}/{y}.mvt", glyphTemplate: nil, tilesetId: "tiles-1",
        wifiOnly: true, generation: generation
    )

    var last: OfflinePackState?
    for await state in downloader.download(request) { last = state }

    #expect(last == .waitingForWiFi)
    // The system refusal is not a server error, so the downloader does not repeat the request.
    #expect(ExpensiveNetworkProtocol.count("/tiles/14/100/9.mvt") == 1)
    let existing = await store.existing(request.regionId, tiles: request.tiles)
    #expect(existing.stored == Set(stored))
    #expect(await store.manifest(request.regionId) == nil)
}
