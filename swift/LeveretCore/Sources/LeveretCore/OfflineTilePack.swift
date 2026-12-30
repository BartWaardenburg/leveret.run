import Foundation

/// One Web Mercator vector tile.
public struct TileCoordinate: Codable, Hashable, Comparable, Sendable {
    public let z: Int
    public let x: Int
    public let y: Int

    public init(z: Int, x: Int, y: Int) {
        self.z = z
        self.x = x
        self.y = y
    }

    /// The path of the tile in a pack and in the tile URL template, for example `14/8414/5384.mvt`.
    public var path: String { "\(z)/\(x)/\(y).mvt" }

    /// Orders by zoom, then column, then row.
    public static func < (lhs: TileCoordinate, rhs: TileCoordinate) -> Bool {
        (lhs.z, lhs.x, lhs.y) < (rhs.z, rhs.x, rhs.y)
    }
}

extension GeoBounds {
    /// The centre of the box.
    public var centre: GeoPoint { GeoPoint(lat: (south + north) / 2, lon: (west + east) / 2) }

    /// `true` when `point` is inside the box or on its edge. A box with its south past its north, or its west
    /// past its east, contains no point.
    public func contains(_ point: GeoPoint) -> Bool {
        south <= north && west <= east && (south...north).contains(point.lat) && (west...east).contains(point.lon)
    }
}

/// The reason that no tile plan exists for a route.
public enum OfflinePackPlanError: Error, Hashable, Sendable {
    /// The route has no point.
    case noPoints
    /// The plan needs more than ``OfflinePackPlan/maxTiles`` tiles.
    case tooManyTiles
}

/// The tiles of an offline pack: a corridor along the route.
public enum OfflinePackPlan {
    /// The largest pack. A longer route needs a smaller buffer or fewer zoom levels.
    public static let maxTiles = 6000
    /// The distance between two sampled points of the route.
    public static let sampleSpacingMetres = 100.0
    /// The metres in one degree of latitude.
    private static let metresPerDegree = 111_320.0

    /// The tiles that touch a box of `bufferMetres` around each point of the route, at each zoom.
    ///
    /// The plan samples the route every 100 m, so a long straight leg stays covered.
    /// The result is sorted and has no duplicate.
    public static func tiles(
        for points: [GeoPoint],
        zoomLevels: ClosedRange<Int> = OfflineMaps.zoomLevels,
        bufferMetres: Double = 1000
    ) -> Result<[TileCoordinate], OfflinePackPlanError> {
        let samples = sampled(points)
        guard !samples.isEmpty else { return .failure(.noPoints) }
        let buffer = max(0, bufferMetres)
        var tiles = Set<TileCoordinate>()
        for zoom in zoomLevels {
            let columnCount = 1 << zoom
            for point in samples {
                let box = self.box(around: point, metres: buffer)
                // A box over the antimeridian has its east column past the last column, so the column wraps.
                let west = OfflineMaps.tileColumn(box.west, zoom: zoom)
                let east = OfflineMaps.tileColumn(box.east, zoom: zoom)
                let columns = east - west + 1 >= columnCount ? 0...(columnCount - 1) : west...east
                let north = OfflineMaps.tileY(box.north, zoom: zoom)
                let south = OfflineMaps.tileY(box.south, zoom: zoom)
                for column in columns {
                    let x = OfflineMaps.wrappedColumn(column, zoom: zoom)
                    for y in north...south {
                        tiles.insert(TileCoordinate(z: zoom, x: x, y: y))
                    }
                }
                if tiles.count > maxTiles { return .failure(.tooManyTiles) }
            }
        }
        return .success(tiles.sorted())
    }

    /// The packs whose route is not in `routeIds`: the runner deleted the route on this iPhone or on another device.
    public static func orphans(_ packs: [OfflinePackManifest], routeIds: Set<String>) -> [OfflinePackManifest] {
        packs.filter { !routeIds.contains($0.routeId) }
    }

    /// The folder name of the pack of a route. A hash keeps any route identifier a safe folder name.
    public static func regionId(routeId: String) -> String {
        "route-" + String(SHA256.hex(Data(routeId.utf8)).prefix(32))
    }

    /// The box of the pack: the route with `bufferMetres` on each side, or `nil` without points.
    public static func bounds(for points: [GeoPoint], bufferMetres: Double = 1000) -> GeoBounds? {
        guard let route = GeoBounds.around(points, paddingDegrees: 0) else { return nil }
        let south = box(around: GeoPoint(lat: route.south, lon: route.west), metres: bufferMetres)
        let north = box(around: GeoPoint(lat: route.north, lon: route.east), metres: bufferMetres)
        return GeoBounds(
            south: south.south, west: max(-180, min(south.west, north.west)),
            north: north.north, east: min(180, max(south.east, north.east))
        )
    }

    /// The route with extra points, so that no two points are more than 100 m apart.
    ///
    /// A leg takes the short way round the globe: a leg over the antimeridian does not cross the whole map.
    static func sampled(_ points: [GeoPoint]) -> [GeoPoint] {
        guard let first = points.first else { return [] }
        var result = [first]
        for (from, to) in zip(points, points.dropFirst()) {
            let distance = RoutePolyline.distanceM(from, to)
            let steps = max(1, Int((distance / sampleSpacingMetres).rounded(.up)))
            let dLon = OfflineMaps.wrappedLongitude(to.lon - from.lon)
            for step in 1...steps {
                let share = Double(step) / Double(steps)
                let lon = OfflineMaps.wrappedLongitude(from.lon + dLon * share)
                result.append(GeoPoint(lat: from.lat + (to.lat - from.lat) * share, lon: lon))
            }
        }
        return result
    }

    /// The box of `metres` on each side of `point`.
    ///
    /// The latitudes stay inside the Web Mercator limits, so the south is never past the north.
    /// The longitudes can pass 180 degrees, so a box over the antimeridian keeps its width.
    private static func box(around point: GeoPoint, metres: Double) -> GeoBounds {
        let lat = OfflineMaps.clampedLatitude(point.lat)
        let dLat = metres / metresPerDegree
        let dLon = metres / (metresPerDegree * max(cos(lat * .pi / 180), 0.01))
        return GeoBounds(
            south: OfflineMaps.clampedLatitude(lat - dLat),
            west: point.lon - dLon,
            north: OfflineMaps.clampedLatitude(lat + dLat),
            east: point.lon + dLon
        )
    }
}

/// The map manifest of `GET /map/manifest`, version 1.
///
/// The phone decodes this copy, because the generated type refuses a document with an unknown key.
public struct MapTileManifest: Codable, Hashable, Sendable {
    public static let currentVersion = 1

    public let version: Int
    /// `true` when the server has tiles.
    public let available: Bool
    /// `true` when the server has the glyph files of the labels.
    public let labels: Bool
    /// The absolute tile URL of another tile host, or `nil` when the API serves the tiles.
    public let tileUrlTemplate: String?
    public let minZoom: Int
    public let maxZoom: Int
    public let bounds: MapTileBounds?
    /// The identity of the tile archive. A new archive gives a new identity.
    public let tilesetId: String

    public init(
        available: Bool, labels: Bool, tileUrlTemplate: String?, minZoom: Int, maxZoom: Int,
        bounds: MapTileBounds?, tilesetId: String
    ) {
        version = Self.currentVersion
        self.available = available
        self.labels = labels
        self.tileUrlTemplate = tileUrlTemplate
        self.minZoom = minZoom
        self.maxZoom = maxZoom
        self.bounds = bounds
        self.tilesetId = tilesetId
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        guard version == Self.currentVersion else {
            throw DecodingError.dataCorruptedError(forKey: .version, in: container, debugDescription: "Unknown map manifest version")
        }
        available = try container.decode(Bool.self, forKey: .available)
        labels = try container.decode(Bool.self, forKey: .labels)
        tileUrlTemplate = try container.decodeIfPresent(String.self, forKey: .tileUrlTemplate)
        minZoom = try container.decode(Int.self, forKey: .minZoom)
        maxZoom = try container.decode(Int.self, forKey: .maxZoom)
        bounds = try container.decodeIfPresent(MapTileBounds.self, forKey: .bounds)
        tilesetId = try container.decode(String.self, forKey: .tilesetId)
    }

    /// The tile URL template: the template of the other tile host, or the tile route of the API.
    public func tileTemplate(apiBase: URL) -> String {
        tileUrlTemplate ?? Self.trimmed(apiBase) + "/tiles/{z}/{x}/{y}.mvt"
    }

    /// The glyph URL template of the API.
    public static func glyphTemplate(apiBase: URL) -> String {
        trimmed(apiBase) + "/tiles/fonts/{fontstack}/{range}.pbf"
    }

    private static func trimmed(_ url: URL) -> String {
        var text = url.absoluteString
        while text.hasSuffix("/") { text.removeLast() }
        return text
    }
}

/// The box of the tiles of the server, in the order of the contract.
public struct MapTileBounds: Codable, Hashable, Sendable {
    public let west: Double
    public let south: Double
    public let east: Double
    public let north: Double

    public init(west: Double, south: Double, east: Double, north: Double) {
        self.west = west
        self.south = south
        self.east = east
        self.north = north
    }
}

/// The font stacks of the labels and the glyph ranges that a pack keeps.
public enum MapGlyphs {
    /// The font stacks that the map style uses.
    public static let fontStacks = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"]
    /// The glyph ranges of Latin text: basic Latin, Latin-1 and Latin Extended.
    public static let ranges = ["0-255", "256-511"]

    /// The path of each glyph file under the shared fonts folder, for example `Noto Sans Regular/0-255.pbf`.
    public static var paths: [String] {
        fontStacks.flatMap { stack in ranges.map { "\(stack)/\($0).pbf" } }
    }
}

/// The description of a downloaded pack, stored as `manifest.json` in the pack folder.
public struct OfflinePackManifest: Codable, Hashable, Sendable {
    public static let currentVersion = 1

    public let version: Int
    public let regionId: String
    public let routeId: String
    public let name: String
    /// The `changeSeq` of the route at the download.
    public let routeChangeSeq: Int
    /// The tileset of the server at the download.
    public let tilesetId: String
    public let bounds: GeoBounds
    public let zoomLevels: ClosedRange<Int>
    public let tileCount: Int
    /// The tiles that the server holds no data for. The pack keeps an empty file for each.
    public let emptyTileCount: Int
    public let byteCount: Int
    /// `true` when the pack has the glyph files of the labels.
    public let labels: Bool
    public let downloadedAt: Date

    public init(
        regionId: String, routeId: String, name: String, routeChangeSeq: Int, tilesetId: String, bounds: GeoBounds,
        zoomLevels: ClosedRange<Int>, tileCount: Int, emptyTileCount: Int, byteCount: Int, labels: Bool, downloadedAt: Date
    ) {
        version = Self.currentVersion
        self.regionId = regionId
        self.routeId = routeId
        self.name = name
        self.routeChangeSeq = routeChangeSeq
        self.tilesetId = tilesetId
        self.bounds = bounds
        self.zoomLevels = zoomLevels
        self.tileCount = tileCount
        self.emptyTileCount = emptyTileCount
        self.byteCount = byteCount
        self.labels = labels
        self.downloadedAt = downloadedAt
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        guard version == Self.currentVersion else {
            throw DecodingError.dataCorruptedError(forKey: .version, in: container, debugDescription: "Unknown pack manifest version")
        }
        regionId = try container.decode(String.self, forKey: .regionId)
        routeId = try container.decode(String.self, forKey: .routeId)
        name = try container.decode(String.self, forKey: .name)
        routeChangeSeq = try container.decode(Int.self, forKey: .routeChangeSeq)
        tilesetId = try container.decode(String.self, forKey: .tilesetId)
        bounds = try container.decode(GeoBounds.self, forKey: .bounds)
        zoomLevels = try container.decode(ClosedRange<Int>.self, forKey: .zoomLevels)
        tileCount = try container.decode(Int.self, forKey: .tileCount)
        emptyTileCount = try container.decode(Int.self, forKey: .emptyTileCount)
        byteCount = try container.decode(Int.self, forKey: .byteCount)
        labels = try container.decode(Bool.self, forKey: .labels)
        downloadedAt = try container.decode(Date.self, forKey: .downloadedAt)
    }

    /// The same pack with the bytes that the store measured on disk.
    public func measured(byteCount: Int) -> OfflinePackManifest {
        OfflinePackManifest(
            regionId: regionId, routeId: routeId, name: name, routeChangeSeq: routeChangeSeq, tilesetId: tilesetId,
            bounds: bounds, zoomLevels: zoomLevels, tileCount: tileCount, emptyTileCount: emptyTileCount,
            byteCount: byteCount, labels: labels, downloadedAt: downloadedAt
        )
    }

    /// The JSON of the manifest, with ISO 8601 dates.
    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    /// The manifest in `data`, or `nil` for a file that is not a version 1 manifest.
    public static func decode(_ data: Data) -> OfflinePackManifest? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try? decoder.decode(OfflinePackManifest.self, from: data)
    }
}

/// The state of the offline pack of one route.
public enum OfflinePackState: Hashable, Sendable {
    /// No pack is on this iPhone. The bytes are the estimate of a download.
    case notDownloaded(estimatedBytes: Int)
    /// The download waits for a Wi-Fi network.
    case waitingForWiFi
    case downloading(completedTiles: Int, totalTiles: Int, bytes: Int)
    case failed(reason: String, completedTiles: Int, totalTiles: Int)
    /// The pack on this iPhone matches the route and the tiles of the server.
    case downloaded(OfflinePackManifest)
    /// The route or the tiles of the server changed after the download.
    case updateAvailable(OfflinePackManifest)

    /// The state of a stored pack, or of a route without a pack.
    ///
    /// An empty `tilesetId` means that the phone does not know the tiles of the server, so only a route change counts.
    public static func of(
        manifest: OfflinePackManifest?, routeChangeSeq: Int, tilesetId: String, estimatedBytes: Int
    ) -> OfflinePackState {
        guard let manifest else { return .notDownloaded(estimatedBytes: estimatedBytes) }
        let routeChanged = OfflineRegionState.of(downloadedSeq: manifest.routeChangeSeq, currentSeq: routeChangeSeq) == .updateAvailable
        let tilesChanged = !tilesetId.isEmpty && tilesetId != manifest.tilesetId
        return routeChanged || tilesChanged ? .updateAvailable(manifest) : .downloaded(manifest)
    }

    /// The pack on this iPhone, or `nil`.
    public var manifest: OfflinePackManifest? {
        switch self {
        case let .downloaded(manifest), let .updateAvailable(manifest): manifest
        default: nil
        }
    }
}

/// The progress of one pack download.
///
/// Each function returns the next progress. After a failure the progress does not change.
public struct OfflinePackProgress: Hashable, Sendable {
    public let totalTiles: Int
    public private(set) var storedTiles: Int
    public private(set) var emptyTiles: Int
    public private(set) var bytes: Int
    /// The reason of the failure, or `nil` while the download runs or after it completes.
    public private(set) var failure: String?

    /// The progress at the start. A retry counts the tiles that the earlier attempt stored.
    public init(totalTiles: Int, storedTiles: Int = 0, emptyTiles: Int = 0, bytes: Int = 0) {
        self.totalTiles = max(0, totalTiles)
        self.storedTiles = min(max(0, storedTiles), self.totalTiles)
        self.emptyTiles = min(max(0, emptyTiles), self.totalTiles - self.storedTiles)
        self.bytes = max(0, bytes)
        failure = nil
    }

    public var completedTiles: Int { storedTiles + emptyTiles }

    /// `true` when each tile is stored or empty and no tile failed.
    public var isComplete: Bool { failure == nil && completedTiles == totalTiles }

    /// A tile with `bytes` of data is on disk.
    public func tileStored(bytes tileBytes: Int) -> OfflinePackProgress {
        guard failure == nil, completedTiles < totalTiles else { return self }
        var next = self
        next.storedTiles += 1
        next.bytes += max(0, tileBytes)
        return next
    }

    /// The server holds no data for a tile.
    public func tileEmpty() -> OfflinePackProgress {
        guard failure == nil, completedTiles < totalTiles else { return self }
        var next = self
        next.emptyTiles += 1
        return next
    }

    /// A tile failed after each retry. The first failure stops the pack.
    public func tileFailed(reason: String) -> OfflinePackProgress {
        guard failure == nil else { return self }
        var next = self
        next.failure = reason
        return next
    }

    /// The state that the screens show while the download runs or after it failed.
    public var state: OfflinePackState {
        if let failure { return .failed(reason: failure, completedTiles: completedTiles, totalTiles: totalTiles) }
        return .downloading(completedTiles: completedTiles, totalTiles: totalTiles, bytes: bytes)
    }
}

/// What the downloader does with one tile response.
public enum OfflineTileOutcome: Hashable, Sendable {
    /// Write the body to the tile file.
    case store
    /// The server holds no data for the tile.
    case empty
    /// Ask again after a delay.
    case retry
}

/// The rules of one tile request.
public enum OfflineTileFetch {
    /// The waits in milliseconds before the first, the second and the third retry.
    public static let retryDelaysMs = [500, 1000, 2000]
    /// The requests that run at the same time.
    public static let concurrentRequests = 6

    /// `true` when a download must wait: the Wi-Fi rule is on, and the path is expensive or not connected.
    public static func waitsForWiFi(wifiOnly: Bool, isConnected: Bool, isExpensive: Bool) -> Bool {
        wifiOnly && (isExpensive || !isConnected)
    }

    /// The outcome of an HTTP status. A transport error is a retry.
    public static func outcome(status: Int) -> OfflineTileOutcome {
        switch status {
        case 200: .store
        case 204: .empty
        default: .retry
        }
    }
}

/// Fills the placeholders of the map style of the bundle.
public enum OfflineMapStyle {
    /// The style with `tiles` as the tile URL template and `glyphs` as the glyph URL template.
    ///
    /// Without `glyphs` the style has no `glyphs` key and no layer with text, so MapLibre asks for no glyph file.
    /// A symbol layer with only an image stays: the direction chevrons of the route need no glyph file.
    /// Returns `nil` when `style` is not a style object with the `leveret` source.
    public static func resolve(_ style: Data, tiles: String, glyphs: String?) -> Data? {
        guard
            var root = (try? JSONSerialization.jsonObject(with: style)) as? [String: Any],
            var sources = root["sources"] as? [String: Any],
            var base = sources["leveret"] as? [String: Any],
            let layers = root["layers"] as? [[String: Any]]
        else { return nil }
        base["tiles"] = [tiles]
        sources["leveret"] = base
        root["sources"] = sources
        if let glyphs {
            root["glyphs"] = glyphs
        } else {
            root.removeValue(forKey: "glyphs")
            root["layers"] = layers.filter { ($0["layout"] as? [String: Any])?["text-field"] == nil }
        }
        return try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys])
    }
}

/// The tone of a route line. The map style draws each tone in its own colour.
public enum MapRouteTone: String, Hashable, Sendable {
    case easy
    case inTarget = "in"
    case run
    case over
    case under
    case route

    /// The tone of a run in `step`: a work step by its side of the power target, else easy.
    public static func of(_ step: RunStepResult?) -> MapRouteTone {
        guard let step, step.kind == .work else { return .easy }
        guard let power = step.averagePowerW, let low = step.plannedMinPowerW, let high = step.plannedMaxPowerW else { return .run }
        if power < low { return .under }
        if power > high { return .over }
        return .inTarget
    }

    /// The tone at each sample of a run. A run without steps is one line in the run tone.
    public static func tones(elapsedSec: [Double], steps: [RunStepResult]) -> [MapRouteTone] {
        guard !steps.isEmpty else { return elapsedSec.map { _ in .run } }
        return elapsedSec.map { second in
            of(steps.last { Double($0.startedAtSec) <= second } ?? steps.first)
        }
    }
}

/// The GeoJSON of the route source of the map style.
public enum MapOverlay {
    /// The rows of points that a map draws as one line each. `isSame` tells whether two points have the same colour.
    ///
    /// The part between two points has the colour of its second point. Each row starts at the last point of the row before it,
    /// and its last point gives its colour. The map, the drawn route and the elevation strip all use these rows.
    public static func rows(count: Int, isSame: (Int, Int) -> Bool) -> [ClosedRange<Int>] {
        guard count > 1 else { return [] }
        var rows: [ClosedRange<Int>] = []
        var start = 0
        for index in 1..<count where index == count - 1 || !isSame(index, index + 1) {
            rows.append(start...index)
            start = index
        }
        return rows
    }

    /// The lines of the route: one `LineString` for each row of points with the same tone and the same colour.
    ///
    /// A line repeats the last point of the line before it, so the route has no gap at a change.
    /// Without one tone for each point, the route is one line in the route tone. With one `0xRRGGBB` colour for each
    /// point, a line has the property `color`, which the map style draws in place of the colour of the tone.
    public static func routeGeoJSON(_ points: [GeoPoint], tones: [MapRouteTone] = [], colours: [UInt32] = []) -> Data {
        var features: [[String: Any]] = []
        if points.count > 1 {
            let tones = tones.count == points.count ? tones : points.map { _ in MapRouteTone.route }
            let colours: [UInt32?] = colours.count == points.count ? colours : points.map { _ in nil }
            features = rows(count: points.count) { tones[$0] == tones[$1] && colours[$0] == colours[$1] }.map { row in
                lineFeature(Array(points[row]), tone: tones[row.upperBound], colour: colours[row.upperBound])
            }
        }
        return collection(features)
    }

    private static func lineFeature(_ points: [GeoPoint], tone: MapRouteTone, colour: UInt32?) -> [String: Any] {
        var properties = ["role": "line", "tone": tone.rawValue]
        if let colour {
            let digits = String(colour & 0xFFFFFF, radix: 16, uppercase: true)
            properties["color"] = "#" + String(repeating: "0", count: 6 - digits.count) + digits
        }
        return [
            "type": "Feature",
            "properties": properties,
            "geometry": ["type": "LineString", "coordinates": points.map { [$0.lon, $0.lat] }],
        ]
    }

    private static func collection(_ features: [[String: Any]]) -> Data {
        let object: [String: Any] = ["type": "FeatureCollection", "features": features]
        return (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
    }
}
