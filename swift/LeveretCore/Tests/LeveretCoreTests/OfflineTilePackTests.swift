import Foundation
import LeveretCore
import Testing

// MARK: Tile maths

@Test func theTileMathsMatchKnownTiles() {
    // Dam square in Amsterdam, the Greenwich observatory, and the Sydney Opera House.
    let cases: [(lat: Double, lon: Double, zoom: Int, x: Int, y: Int)] = [
        (52.3731, 4.8926, 14, 8414, 5384),
        (51.4779, -0.0015, 15, 16383, 10900),
        (-33.8568, 151.2153, 12, 3768, 2457),
    ]
    for item in cases {
        #expect(OfflineMaps.tileX(item.lon, zoom: item.zoom) == item.x)
        #expect(OfflineMaps.tileY(item.lat, zoom: item.zoom) == item.y)
    }
    #expect(OfflineMaps.tileX(180, zoom: 3) == 7)
    #expect(OfflineMaps.tileY(89, zoom: 3) == 0)
    #expect(TileCoordinate(z: 14, x: 8414, y: 5384).path == "14/8414/5384.mvt")
}

// MARK: Corridor plan

/// A straight line of about 5 km to the north-east of Utrecht.
private let diagonal: [GeoPoint] = [GeoPoint(lat: 52.09, lon: 5.12), GeoPoint(lat: 52.1218, lon: 5.1717)]

@Test func theCorridorPlanOfAStraightLineHasNoDuplicateAndStaysInsideTheBox() throws {
    #expect(abs(RoutePolyline.lengthM(diagonal) - 5000) < 100)
    let tiles = try OfflinePackPlan.tiles(for: diagonal).get()
    #expect(tiles == tiles.sorted())
    #expect(Set(tiles).count == tiles.count)
    #expect(Set(tiles.map(\.z)) == Set(OfflineMaps.zoomLevels))

    let bounds = try #require(OfflinePackPlan.bounds(for: diagonal))
    for zoom in OfflineMaps.zoomLevels {
        let atZoom = tiles.filter { $0.z == zoom }
        let boxCount = OfflineMaps.tileCount(bounds, zoomLevels: zoom...zoom)
        #expect(atZoom.count <= boxCount)
        #expect(atZoom.allSatisfy { tile in
            (OfflineMaps.tileX(bounds.west, zoom: zoom)...OfflineMaps.tileX(bounds.east, zoom: zoom)).contains(tile.x)
                && (OfflineMaps.tileY(bounds.north, zoom: zoom)...OfflineMaps.tileY(bounds.south, zoom: zoom)).contains(tile.y)
        })
    }
    // A diagonal corridor leaves out the far corners of its box at street zoom.
    let streetCount = tiles.filter { $0.z == 15 }.count
    #expect(streetCount < OfflineMaps.tileCount(bounds, zoomLevels: 15...15))
    // Zoom 8 tiles are about 100 km wide, so the corridor fits in one or two.
    #expect((1...2).contains(tiles.filter { $0.z == 8 }.count))
}

@Test func theCorridorPlanCoversEveryPointOfTheRoute() throws {
    let tiles = Set(try OfflinePackPlan.tiles(for: diagonal, zoomLevels: 15...15, bufferMetres: 0).get())
    for point in diagonal {
        #expect(tiles.contains(TileCoordinate(z: 15, x: OfflineMaps.tileX(point.lon, zoom: 15), y: OfflineMaps.tileY(point.lat, zoom: 15))))
    }
    // The sampled points cover the middle of the leg too, so the line has no gap.
    let columns = Set(tiles.map(\.x))
    let west = OfflineMaps.tileX(diagonal[0].lon, zoom: 15)
    let east = OfflineMaps.tileX(diagonal[1].lon, zoom: 15)
    #expect(columns == Set(west...east))
}

@Test(arguments: [86.0, -86.0, 90.0, -90.0])
func aRoutePastTheMercatorLimitPlansEdgeTilesWithoutACrash(latitude: Double) throws {
    let route = [GeoPoint(lat: latitude, lon: 10), GeoPoint(lat: latitude, lon: 10.01)]
    let tiles = try OfflinePackPlan.tiles(for: route).get()
    #expect(!tiles.isEmpty)
    for tile in tiles {
        let count = 1 << tile.z
        #expect((0..<count).contains(tile.x))
        #expect((0..<count).contains(tile.y))
        // The 1 km buffer stays far inside the rows of 84.9 degrees, about 17 km from the edge.
        #expect(latitude > 0 ? tile.y <= OfflineMaps.tileY(84.9, zoom: tile.z) : tile.y >= OfflineMaps.tileY(-84.9, zoom: tile.z))
    }
    let bounds = try #require(OfflinePackPlan.bounds(for: route))
    #expect(bounds.south <= bounds.north)
    #expect(bounds.contains(bounds.centre))
    for zoom in [0, 8, 15] {
        let count = 1 << zoom
        #expect((0..<count).contains(OfflineMaps.tileY(latitude, zoom: zoom)))
    }
}

@Test func aRouteOverTheAntimeridianPlansOnlyTheLocalTiles() throws {
    // About 222 m across the 180th meridian on the equator.
    let route = [GeoPoint(lat: 0, lon: 179.999), GeoPoint(lat: 0, lon: -179.999)]
    #expect(RoutePolyline.lengthM(route) < 250)
    let tiles = try OfflinePackPlan.tiles(for: route).get()
    // A 1 km buffer at zoom 15 is about one tile of 1.2 km on each side, so each zoom has a few tiles at each edge.
    #expect(tiles.count < 120)
    #expect(Set(tiles).count == tiles.count)
    for tile in tiles {
        let count = 1 << tile.z
        let nearEdge = tile.x <= 1 || tile.x >= count - 2
        #expect(nearEdge, "tile \(tile.path) is far from the antimeridian")
    }
    for zoom in OfflineMaps.zoomLevels {
        let columns = Set(tiles.filter { $0.z == zoom }.map(\.x))
        #expect(columns.contains(0))
        #expect(columns.contains((1 << zoom) - 1))
    }
}

@Test func theCorridorPlanRefusesARouteWithoutPointsAndATooLargePlan() {
    #expect(OfflinePackPlan.tiles(for: []) == .failure(.noPoints))
    // Amsterdam to Maastricht at street zoom with a 5 km buffer needs far more than 6000 tiles.
    let long = [GeoPoint(lat: 52.37, lon: 4.89), GeoPoint(lat: 50.85, lon: 5.69)]
    #expect(OfflinePackPlan.tiles(for: long, zoomLevels: 8...15, bufferMetres: 5000) == .failure(.tooManyTiles))
    let single = OfflinePackPlan.tiles(for: [GeoPoint(lat: 52.37, lon: 4.89)], zoomLevels: 8...8, bufferMetres: 10)
    #expect(single == .success([TileCoordinate(z: 8, x: 131, y: 84)]))
}

@Test func aPackWithoutItsRouteIsAnOrphan() {
    let pack = { (routeId: String) in
        OfflinePackManifest(
            regionId: OfflinePackPlan.regionId(routeId: routeId), routeId: routeId, name: routeId, routeChangeSeq: 1,
            tilesetId: "tiles-1", bounds: GeoBounds(south: 52, west: 4, north: 53, east: 5), zoomLevels: 8...15,
            tileCount: 1, emptyTileCount: 0, byteCount: 1, labels: false, downloadedAt: Date(timeIntervalSince1970: 0)
        )
    }
    let packs = [pack("kept"), pack("deleted"), pack("deleted-elsewhere")]
    #expect(OfflinePackPlan.orphans(packs, routeIds: ["kept", "new"]).map(\.routeId) == ["deleted", "deleted-elsewhere"])
    #expect(OfflinePackPlan.orphans(packs, routeIds: []).count == 3)
    #expect(OfflinePackPlan.orphans([], routeIds: ["kept"]).isEmpty)
}

@Test func theRegionIdIsASafeStableFolderName() {
    let id = OfflinePackPlan.regionId(routeId: "../route 1")
    #expect(id == OfflinePackPlan.regionId(routeId: "../route 1"))
    #expect(id != OfflinePackPlan.regionId(routeId: "route 1"))
    #expect(id.hasPrefix("route-") && id.count == 38)
    #expect(id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" })
}

@Test func theBoundsCentreAndContainsFollowTheBox() {
    let box = GeoBounds(south: 52, west: 4, north: 53, east: 5)
    #expect(box.centre == GeoPoint(lat: 52.5, lon: 4.5))
    #expect(box.contains(GeoPoint(lat: 52, lon: 5)))
    #expect(!box.contains(GeoPoint(lat: 51.9, lon: 4.5)))
}

// MARK: Manifests

@Test func thePackManifestKeepsEachFieldThroughItsCodec() throws {
    let manifest = OfflinePackManifest(
        regionId: "route-1", routeId: "route-1", name: "Amstel Loop", routeChangeSeq: 4, tilesetId: "\"etag-1\"",
        bounds: GeoBounds(south: 52.3, west: 4.8, north: 52.4, east: 4.95), zoomLevels: 8...15, tileCount: 148,
        emptyTileCount: 12, byteCount: 2_400_000, labels: true, downloadedAt: Date(timeIntervalSince1970: 1_766_400_000)
    )
    let data = try manifest.encoded()
    #expect(OfflinePackManifest.decode(data) == manifest)
    let text = String(decoding: data, as: UTF8.self)
    #expect(text.contains("\"version\":1"))
    #expect(text.contains("\"zoomLevels\":[8,15]"))
    #expect(text.contains("2025-12-22T"))
    #expect(manifest.measured(byteCount: 10).byteCount == 10)

    let later = text.replacingOccurrences(of: "\"version\":1", with: "\"version\":2")
    #expect(OfflinePackManifest.decode(Data(later.utf8)) == nil)
    #expect(OfflinePackManifest.decode(Data("{}".utf8)) == nil)
}

@Test func theMapManifestDecodesTheServerDocumentWithNulls() throws {
    let absent = Data("""
    {"version":1,"available":false,"labels":false,"tileUrlTemplate":null,"minZoom":0,"maxZoom":15,"bounds":null,"tilesetId":""}
    """.utf8)
    let manifest = try JSONDecoder().decode(MapTileManifest.self, from: absent)
    #expect(!manifest.available)
    #expect(manifest.bounds == nil)
    let base = try #require(URL(string: "https://leveret.run/api/"))
    #expect(manifest.tileTemplate(apiBase: base) == "https://leveret.run/api/tiles/{z}/{x}/{y}.mvt")
    #expect(MapTileManifest.glyphTemplate(apiBase: base) == "https://leveret.run/api/tiles/fonts/{fontstack}/{range}.pbf")

    let hosted = Data("""
    {"version":1,"available":true,"labels":true,"tileUrlTemplate":"https://tiles.example.org/{z}/{x}/{y}.mvt","minZoom":0,"maxZoom":15,"bounds":{"west":3.2,"south":50.7,"east":7.3,"north":53.6},"tilesetId":"abc"}
    """.utf8)
    let other = try JSONDecoder().decode(MapTileManifest.self, from: hosted)
    #expect(other.tileTemplate(apiBase: base) == "https://tiles.example.org/{z}/{x}/{y}.mvt")
    #expect(other.bounds == MapTileBounds(west: 3.2, south: 50.7, east: 7.3, north: 53.6))

    let future = Data(String(decoding: hosted, as: UTF8.self).replacingOccurrences(of: "\"version\":1", with: "\"version\":2").utf8)
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(MapTileManifest.self, from: future) }
}

// MARK: Pack state

private func manifest(seq: Int, tileset: String) -> OfflinePackManifest {
    OfflinePackManifest(
        regionId: "r", routeId: "r", name: "Loop", routeChangeSeq: seq, tilesetId: tileset,
        bounds: GeoBounds(south: 52, west: 4, north: 53, east: 5), zoomLevels: 8...15, tileCount: 10,
        emptyTileCount: 0, byteCount: 100, labels: false, downloadedAt: Date(timeIntervalSince1970: 0)
    )
}

@Test func thePackStateFollowsTheRouteAndTheTileset() {
    #expect(OfflinePackState.of(manifest: nil, routeChangeSeq: 1, tilesetId: "a", estimatedBytes: 9) == .notDownloaded(estimatedBytes: 9))
    let stored = manifest(seq: 3, tileset: "a")
    #expect(OfflinePackState.of(manifest: stored, routeChangeSeq: 3, tilesetId: "a", estimatedBytes: 0) == .downloaded(stored))
    #expect(OfflinePackState.of(manifest: stored, routeChangeSeq: 4, tilesetId: "a", estimatedBytes: 0) == .updateAvailable(stored))
    #expect(OfflinePackState.of(manifest: stored, routeChangeSeq: 3, tilesetId: "b", estimatedBytes: 0) == .updateAvailable(stored))
    // Without the manifest of the server, only a route change counts.
    #expect(OfflinePackState.of(manifest: stored, routeChangeSeq: 3, tilesetId: "", estimatedBytes: 0) == .downloaded(stored))
    #expect(OfflinePackState.downloaded(stored).manifest == stored)
    #expect(OfflinePackState.waitingForWiFi.manifest == nil)
}

// MARK: Progress

@Test func theProgressCountsStoredAndEmptyTiles() {
    let start = OfflinePackProgress(totalTiles: 3)
    #expect(start.state == .downloading(completedTiles: 0, totalTiles: 3, bytes: 0))
    let stored = start.tileStored(bytes: 1200)
    #expect(stored.storedTiles == 1 && stored.bytes == 1200)
    let empty = stored.tileEmpty()
    #expect(empty.emptyTiles == 1 && empty.completedTiles == 2 && !empty.isComplete)
    let done = empty.tileStored(bytes: 800)
    #expect(done.isComplete)
    #expect(done.state == .downloading(completedTiles: 3, totalTiles: 3, bytes: 2000))
    // A tile past the total changes nothing.
    #expect(done.tileStored(bytes: 50) == done)
    #expect(done.tileEmpty() == done)
}

@Test func theFirstFailedTileStopsTheProgress() {
    let failed = OfflinePackProgress(totalTiles: 4).tileStored(bytes: 10).tileFailed(reason: "Server error 500")
    #expect(failed.state == .failed(reason: "Server error 500", completedTiles: 1, totalTiles: 4))
    #expect(!failed.isComplete)
    #expect(failed.tileStored(bytes: 10) == failed)
    #expect(failed.tileEmpty() == failed)
    #expect(failed.tileFailed(reason: "Other") == failed)
}

@Test func aRetryStartsFromTheTilesOnDisk() {
    let resumed = OfflinePackProgress(totalTiles: 10, storedTiles: 6, emptyTiles: 2, bytes: 600)
    #expect(resumed.state == .downloading(completedTiles: 8, totalTiles: 10, bytes: 600))
    let clamped = OfflinePackProgress(totalTiles: 2, storedTiles: 5, emptyTiles: 5, bytes: -1)
    #expect(clamped.completedTiles == 2 && clamped.bytes == 0 && clamped.isComplete)
    #expect(OfflinePackProgress(totalTiles: 0).isComplete)
}

@Test func aWiFiOnlyDownloadWaitsOnAnExpensiveOrAMissingPath() {
    #expect(OfflineTileFetch.waitsForWiFi(wifiOnly: true, isConnected: true, isExpensive: true))
    #expect(OfflineTileFetch.waitsForWiFi(wifiOnly: true, isConnected: false, isExpensive: false))
    #expect(!OfflineTileFetch.waitsForWiFi(wifiOnly: true, isConnected: true, isExpensive: false))
    #expect(!OfflineTileFetch.waitsForWiFi(wifiOnly: false, isConnected: true, isExpensive: true))
}

@Test func theTileOutcomeFollowsTheStatus() {
    #expect(OfflineTileFetch.outcome(status: 200) == .store)
    #expect(OfflineTileFetch.outcome(status: 204) == .empty)
    #expect(OfflineTileFetch.outcome(status: 404) == .retry)
    #expect(OfflineTileFetch.outcome(status: 503) == .retry)
    #expect(OfflineTileFetch.retryDelaysMs == [500, 1000, 2000])
}

// MARK: Style and overlay

private let style = Data("""
{"version":8,"glyphs":"__GLYPHS__","sources":{"leveret":{"type":"vector","tiles":["__TILES__"]}},
"layers":[{"id":"water","type":"fill"},{"id":"places_label","type":"symbol"},{"id":"route_line","type":"line"}]}
""".utf8)

@Test func theStyleTakesTheTileAndGlyphTemplates() throws {
    let resolved = try #require(OfflineMapStyle.resolve(style, tiles: "file:///p/{z}/{x}/{y}.mvt", glyphs: "file:///f/{fontstack}/{range}.pbf"))
    let root = try #require(try JSONSerialization.jsonObject(with: resolved) as? [String: Any])
    #expect(root["glyphs"] as? String == "file:///f/{fontstack}/{range}.pbf")
    let source = (root["sources"] as? [String: Any])?["leveret"] as? [String: Any]
    #expect(source?["tiles"] as? [String] == ["file:///p/{z}/{x}/{y}.mvt"])
    #expect((root["layers"] as? [Any])?.count == 3)
    #expect(!String(decoding: resolved, as: UTF8.self).contains("__"))
}

@Test func theStyleWithoutGlyphsHasNoSymbolLayer() throws {
    let resolved = try #require(OfflineMapStyle.resolve(style, tiles: "https://t/{z}/{x}/{y}.mvt", glyphs: nil))
    let root = try #require(try JSONSerialization.jsonObject(with: resolved) as? [String: Any])
    #expect(root["glyphs"] == nil)
    let ids = (root["layers"] as? [[String: Any]])?.compactMap { $0["id"] as? String }
    #expect(ids == ["water", "route_line"])
    #expect(OfflineMapStyle.resolve(Data("[]".utf8), tiles: "t", glyphs: nil) == nil)
}

@Test func theToneOfAStepFollowsItsTarget() {
    func step(_ kind: PreparedStepKind, start: Int, power: Double?, low: Double? = 250, high: Double? = 270) -> RunStepResult {
        RunStepResult(
            stepIndex: start, name: "s", kind: kind, startedAtSec: start, endedAtSec: start + 60, actualDurationSec: 60,
            actualDistanceM: 200, averagePowerW: power, plannedMinPowerW: low, plannedMaxPowerW: high
        )
    }
    #expect(MapRouteTone.of(nil) == .easy)
    #expect(MapRouteTone.of(step(.warmUp, start: 0, power: 200)) == .easy)
    #expect(MapRouteTone.of(step(.work, start: 0, power: 240)) == .under)
    #expect(MapRouteTone.of(step(.work, start: 0, power: 260)) == .inTarget)
    #expect(MapRouteTone.of(step(.work, start: 0, power: 280)) == .over)
    #expect(MapRouteTone.of(step(.work, start: 0, power: nil)) == .run)
    let steps = [step(.warmUp, start: 0, power: 200), step(.work, start: 60, power: 260)]
    #expect(MapRouteTone.tones(elapsedSec: [0, 59, 60, 90], steps: steps) == [.easy, .easy, .inTarget, .inTarget])
    #expect(MapRouteTone.tones(elapsedSec: [0, 1], steps: []) == [.run, .run])
}

@Test func theRouteOverlaySplitsLinesAtEachToneChangeWithoutAGap() throws {
    let points = (0..<5).map { GeoPoint(lat: 52.0 + Double($0) * 0.01, lon: 5.0) }
    let data = MapOverlay.routeGeoJSON(points, tones: [.easy, .easy, .inTarget, .inTarget, .easy])
    let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    let features = try #require(root["features"] as? [[String: Any]])
    let tones = features.compactMap { ($0["properties"] as? [String: Any])?["tone"] as? String }
    #expect(tones == ["easy", "in", "easy"])
    let counts = features.compactMap { (($0["geometry"] as? [String: Any])?["coordinates"] as? [Any])?.count }
    #expect(counts == [2, 3, 2])

    let plain = try #require(try JSONSerialization.jsonObject(with: MapOverlay.routeGeoJSON(points)) as? [String: Any])
    let plainFeatures = try #require(plain["features"] as? [[String: Any]])
    #expect(plainFeatures.count == 1)
    #expect((plainFeatures[0]["properties"] as? [String: Any])?["tone"] as? String == "route")
}

@Test func theMarksHoldTheStartTheFinishAndEachKilometre() throws {
    // About 3.3 km to the north.
    let points = (0...30).map { GeoPoint(lat: 52.0 + Double($0) * 0.001, lon: 5.0) }
    let root = try #require(try JSONSerialization.jsonObject(with: MapOverlay.marksGeoJSON(points)) as? [String: Any])
    let kinds = (root["features"] as? [[String: Any]])?.compactMap { ($0["properties"] as? [String: Any])?["kind"] as? String }
    #expect(kinds == ["start", "finish", "km", "km", "km"])
    let empty = try #require(try JSONSerialization.jsonObject(with: MapOverlay.marksGeoJSON([])) as? [String: Any])
    #expect((empty["features"] as? [Any])?.isEmpty == true)
    #expect(MapGlyphs.paths.count == MapGlyphs.fontStacks.count * MapGlyphs.ranges.count)
}
