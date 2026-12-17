import LeveretCore
import Testing

@Test func theBoundsCoverEveryPointWithPadding() {
    let points = [GeoPoint(lat: 52.35, lon: 4.90), GeoPoint(lat: 52.37, lon: 4.88)]
    let bounds = GeoBounds.around(points, paddingDegrees: 0.01)
    let expected = [52.34, 4.87, 52.38, 4.91]
    let actual = [bounds?.south, bounds?.west, bounds?.north, bounds?.east].map { $0 ?? .nan }
    #expect(zip(actual, expected).allSatisfy { abs($0 - $1) < 1e-9 })
    #expect(GeoBounds.around([]) == nil)
}

@Test func oneTileAtEachZoomCoversAPoint() {
    let point = GeoBounds(south: 52.35, west: 4.9, north: 52.35, east: 4.9)
    #expect(OfflineMaps.tileCount(point) == OfflineMaps.zoomLevels.count)
    #expect(OfflineMaps.estimatedBytes(point) == OfflineMaps.zoomLevels.count * OfflineMaps.bytesPerTile)
}

@Test func aLargerRegionNeedsMoreTiles() {
    let small = GeoBounds(south: 52.35, west: 4.88, north: 52.37, east: 4.91)
    let large = GeoBounds(south: 52.30, west: 4.80, north: 52.42, east: 5.00)
    #expect(OfflineMaps.tileCount(large) > OfflineMaps.tileCount(small))
    // At zoom 0 the whole world is one tile.
    #expect(OfflineMaps.tileCount(large, zoomLevels: 0...0) == 1)
}

@Test func theRegionStateFollowsTheRouteChange() {
    #expect(OfflineRegionState.of(downloadedSeq: nil, currentSeq: 3) == .notDownloaded)
    #expect(OfflineRegionState.of(downloadedSeq: 3, currentSeq: 3) == .downloaded)
    #expect(OfflineRegionState.of(downloadedSeq: 2, currentSeq: 3) == .updateAvailable)
}

@Test func theStorageBreakdownSplitsRegionsAndRoutes() {
    let breakdown = OfflineStorageBreakdown(regionBytes: 48_000_000, routeBytes: 2_000_000)
    #expect(breakdown.totalBytes == 50_000_000)
    #expect(abs(breakdown.regionShare - 0.96) < 1e-12)
    #expect(OfflineStorageBreakdown(regionBytes: 0, routeBytes: 0).regionShare == 0)
    #expect(OfflineMaps.size(82_400_000) == "82 MB")
    #expect(OfflineMaps.size(4_420_000) == "4.4 MB")
    #expect(OfflineMaps.size(420_000) == "420 KB")
    #expect(OfflineMaps.size(1_201) == "2 KB")
    #expect(OfflineMaps.size(0) == "0 KB")
}
