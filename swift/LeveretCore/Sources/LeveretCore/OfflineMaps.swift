import Foundation

/// A box of latitudes and longitudes.
public struct GeoBounds: Codable, Hashable, Sendable {
    public let south: Double
    public let west: Double
    public let north: Double
    public let east: Double

    public init(south: Double, west: Double, north: Double, east: Double) {
        self.south = south
        self.west = west
        self.north = north
        self.east = east
    }

    /// The box around `points` with `paddingDegrees` on each side, or `nil` without points.
    ///
    /// The latitudes stay inside the Web Mercator limits, so the south of the box is never past its north.
    public static func around(_ points: [GeoPoint], paddingDegrees: Double = 0.01) -> GeoBounds? {
        guard let first = points.first else { return nil }
        var south = first.lat, north = first.lat, west = first.lon, east = first.lon
        for point in points.dropFirst() {
            south = min(south, point.lat)
            north = max(north, point.lat)
            west = min(west, point.lon)
            east = max(east, point.lon)
        }
        let pad = max(0, paddingDegrees)
        return GeoBounds(
            south: OfflineMaps.clampedLatitude(south - pad),
            west: max(-180, west - pad),
            north: OfflineMaps.clampedLatitude(north + pad),
            east: min(180, east + pad)
        )
    }
}

/// The download state of one offline map region.
public enum OfflineRegionState: String, Codable, Hashable, Sendable {
    /// The region is not on this iPhone.
    case notDownloaded
    /// The region on this iPhone matches the route.
    case downloaded
    /// The route changed after the download, so the region on this iPhone is old.
    case updateAvailable

    /// The state of a region that was stored at `downloadedSeq` for a route that is now at `currentSeq`.
    public static func of(downloadedSeq: Int?, currentSeq: Int) -> OfflineRegionState {
        guard let downloadedSeq else { return .notDownloaded }
        return currentSeq > downloadedSeq ? .updateAvailable : .downloaded
    }
}

/// The bytes on this iPhone, split into map regions and saved routes.
public struct OfflineStorageBreakdown: Hashable, Sendable {
    public let regionBytes: Int
    public let routeBytes: Int

    public init(regionBytes: Int, routeBytes: Int) {
        self.regionBytes = max(0, regionBytes)
        self.routeBytes = max(0, routeBytes)
    }

    public var totalBytes: Int { regionBytes + routeBytes }

    /// The share of the map regions, from 0 to 1. An empty store gives 0.
    public var regionShare: Double {
        totalBytes > 0 ? Double(regionBytes) / Double(totalBytes) : 0
    }
}

/// The size estimate of offline map regions.
public enum OfflineMaps {
    /// The zoom levels that a region keeps.
    ///
    /// The tile archive stops at zoom 15. Zoom 8 fits a long route on a phone screen.
    public static let zoomLevels: ClosedRange<Int> = 8...15
    /// The average size of one vector map tile in bytes.
    public static let bytesPerTile = 18_000

    /// The count of Web Mercator tiles that cover `bounds` over `zoomLevels`.
    public static func tileCount(_ bounds: GeoBounds, zoomLevels: ClosedRange<Int> = zoomLevels) -> Int {
        zoomLevels.reduce(0) { total, zoom in
            let west = tileX(bounds.west, zoom: zoom)
            let east = tileX(bounds.east, zoom: zoom)
            let north = tileY(bounds.north, zoom: zoom)
            let south = tileY(bounds.south, zoom: zoom)
            return total + (abs(east - west) + 1) * (abs(south - north) + 1)
        }
    }

    /// The estimated bytes of a region that covers `bounds`.
    public static func estimatedBytes(_ bounds: GeoBounds) -> Int {
        tileCount(bounds) * bytesPerTile
    }

    /// The bytes as a size for a person, for example `82 MB`, `4.4 MB` or `12 KB`.
    public static func size(_ bytes: Int) -> String {
        let clamped = max(0, bytes)
        let megabytes = Double(clamped) / 1_000_000
        if megabytes >= 10 { return "\(Int(megabytes.rounded())) MB" }
        if megabytes >= 1 { return "\(RunFormat.fixed(megabytes, digits: 1)) MB" }
        let kilobytes = Int((Double(clamped) / 1000).rounded(.up))
        return "\(kilobytes) KB"
    }

    /// The north and the south limit of Web Mercator tiles in degrees.
    public static let maxLatitude = 85.05112878

    /// The Web Mercator tile column of `lon` at `zoom`, clamped to the tiles of that zoom.
    public static func tileX(_ lon: Double, zoom: Int) -> Int {
        let count = 1 << zoom
        return min(max(0, tileColumn(lon, zoom: zoom)), count - 1)
    }

    /// The Web Mercator tile column of `lon` at `zoom` without the clamp.
    ///
    /// A longitude past 180 degrees gives a column past the last column, so a box over the antimeridian
    /// keeps its order. ``wrappedColumn(_:zoom:)`` gives the real column.
    public static func tileColumn(_ lon: Double, zoom: Int) -> Int {
        Int(((lon + 180) / 360 * Double(1 << zoom)).rounded(.down))
    }

    /// The column `x` inside the columns of `zoom`: a column past the antimeridian starts again at column 0.
    public static func wrappedColumn(_ x: Int, zoom: Int) -> Int {
        let count = 1 << zoom
        return ((x % count) + count) % count
    }

    /// The Web Mercator tile row of `lat` at `zoom`, clamped to the tiles of that zoom.
    ///
    /// Row 0 is the north edge. A latitude past ``maxLatitude`` counts as the edge.
    public static func tileY(_ lat: Double, zoom: Int) -> Int {
        let count = 1 << zoom
        let radians = clampedLatitude(lat) * .pi / 180
        let y = Int(((1 - log(tan(radians) + 1 / cos(radians)) / .pi) / 2 * Double(count)).rounded(.down))
        return min(max(0, y), count - 1)
    }

    /// The latitude inside the Web Mercator limits.
    public static func clampedLatitude(_ lat: Double) -> Double {
        min(maxLatitude, max(-maxLatitude, lat))
    }

    /// The longitude in the range from -180 to 180 degrees. 180 degrees gives -180 degrees.
    public static func wrappedLongitude(_ lon: Double) -> Double {
        var shifted = (lon + 180).truncatingRemainder(dividingBy: 360)
        if shifted < 0 { shifted += 360 }
        return shifted - 180
    }
}
