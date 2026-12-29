import Foundation

/// The ground feature classes of a binary `LRP1` route pack.
public enum RoutePackClass: UInt8, CaseIterable, Hashable, Sendable {
    case waterArea = 1
    case waterLine = 2
    case woods = 3
    case open = 4
    case roadMajor = 5
    case roadMinor = 6
    case path = 7

    /// `true` when the class represents filled polygon areas.
    public var isPolygon: Bool {
        switch self {
        case .waterArea, .woods, .open: true
        case .waterLine, .roadMajor, .roadMinor, .path: false
        }
    }
}

/// An axis-aligned bounding box in the flat plane of a route, in meters.
public struct RouteBounds: Hashable, Sendable {
    public var minX: Double
    public var minY: Double
    public var maxX: Double
    public var maxY: Double

    public init(minX: Double, minY: Double, maxX: Double, maxY: Double) {
        self.minX = minX
        self.minY = minY
        self.maxX = maxX
        self.maxY = maxY
    }

    /// `true` when this box touches or overlaps the circle centered at `center` with radius `radiusM`.
    public func intersects(center: RoutePoint, radiusM: Double) -> Bool {
        let clampedX = min(max(center.x, minX), maxX)
        let clampedY = min(max(center.y, minY), maxY)
        let dx = center.x - clampedX
        let dy = center.y - clampedY
        return dx * dx + dy * dy <= radiusM * radiusM
    }
}

/// A decoded binary `LRP1` route pack with pre-projected local coordinates and a spatial index.
public struct RoutePack: Hashable, Sendable {
    public static let magic: [UInt8] = [0x4C, 0x52, 0x50, 0x31]
    public static let version: UInt8 = 1
    /// The hard byte cap of one route pack (384 KB).
    public static let maximumBytes = 393_216
    public static let maximumFeatures = 20_000
    public static let maximumPoints = 200_000
    public static let detailLOD: UInt8 = 0
    public static let overviewLOD: UInt8 = 1

    /// One decoded line or polygon feature in the flat plane of the route.
    public struct Feature: Hashable, Sendable {
        public let kind: RoutePackClass
        public let lod: UInt8
        public let isPolygon: Bool
        /// One polyline for a line feature, or one or more rings for a polygon feature.
        public let rings: [[RoutePoint]]
        public let bounds: RouteBounds
        public let pointCount: Int

        public init(kind: RoutePackClass, lod: UInt8, isPolygon: Bool, rings: [[RoutePoint]], bounds: RouteBounds, pointCount: Int) {
            self.kind = kind
            self.lod = lod
            self.isPolygon = isPolygon
            self.rings = rings
            self.bounds = bounds
            self.pointCount = pointCount
        }
    }

    public let flags: UInt8
    /// `true` when the builder dropped ground classes to fit within ``maximumBytes``.
    public var didDropClasses: Bool { (flags & 1) != 0 }
    /// The corridor half-width around the route, in meters.
    public let bufferM: UInt16
    public let originLatE5: Int32
    public let originLonE5: Int32
    public let extentLatE5: UInt32
    public let extentLonE5: UInt32
    /// The 16 lowercase hex characters of the route line hash.
    public let routeHash: String
    /// The 16 lowercase hex characters of the tileset hash.
    public let tilesetHash: String
    public let features: [Feature]
    public let index: RoutePackIndex

    /// The validated header fields of a binary `LRP1` route pack.
    public struct Header: Hashable, Sendable {
        public let flags: UInt8
        public let bufferM: UInt16
        public let routeHash: String
        public let tilesetHash: String

        public init(flags: UInt8, bufferM: UInt16, routeHash: String, tilesetHash: String) {
            self.flags = flags
            self.bufferM = bufferM
            self.routeHash = routeHash
            self.tilesetHash = tilesetHash
        }
    }

    /// Decodes a binary `LRP1` pack for `line` and `routeHash`, or returns `nil` on any invalid or mismatched input.
    public init?(data: Data, line: RouteLine, routeHash: String) {
        guard let decoded = Self.decode(data: data, line: line, expectedRouteHash: routeHash) else { return nil }
        self = decoded
    }

    /// Validates `data` as a well-formed `LRP1` pack for `routeHash` and returns its header, or `nil`.
    public static func validate(data: Data, routeHash: String) -> Header? {
        guard let pack = decode(data: data, line: nil, expectedRouteHash: routeHash) else { return nil }
        return Header(flags: pack.flags, bufferM: pack.bufferM, routeHash: pack.routeHash, tilesetHash: pack.tilesetHash)
    }

    /// Returns `true` when `data` is a well-formed `LRP1` pack for `routeHash`.
    public static func isValid(data: Data, routeHash: String) -> Bool {
        validate(data: data, routeHash: routeHash) != nil
    }

    /// Returns the 16 lowercase hexadecimal characters of the SHA-256 of `tilesetId`.
    public static func tilesetHash(of tilesetId: String) -> String {
        String(SHA256.hex(Data(tilesetId.utf8)).prefix(16))
    }

    private static func decode(data: Data, line: RouteLine?, expectedRouteHash: String) -> RoutePack? {
        guard data.count <= maximumBytes, WatchRouteDocument.isHash(expectedRouteHash) else { return nil }
        var reader = ByteReader(data)
        guard let magicBytes = reader.readBytes(4), magicBytes == magic,
              let fileVersion = reader.readUInt8(), fileVersion == version,
              let flags = reader.readUInt8(),
              let bufferM = reader.readUInt16LE(),
              let originLat = reader.readInt32LE(),
              let originLon = reader.readInt32LE(),
              let extentLat = reader.readUInt32LE(),
              let extentLon = reader.readUInt32LE(),
              let routeHashBytes = reader.readBytes(8),
              let tilesetHashBytes = reader.readBytes(8),
              let layerCount = reader.readUInt8()
        else { return nil }

        guard (-9_000_000...9_000_000).contains(originLat),
              (-18_000_000...18_000_000).contains(originLon)
        else { return nil }

        let decodedRouteHash = hexString(routeHashBytes)
        guard decodedRouteHash == expectedRouteHash else { return nil }
        let decodedTilesetHash = hexString(tilesetHashBytes)

        var features: [Feature] = []
        var totalFeatures = 0
        var totalPoints = 0

        for _ in 0..<Int(layerCount) {
            guard let rawClass = reader.readUInt8(),
                  let lod = reader.readUInt8(),
                  let geometry = reader.readUInt8(),
                  let rawByteLength = reader.readUInt32LE()
            else { return nil }

            let byteLength = Int(rawByteLength)
            guard byteLength <= reader.remaining else { return nil }
            let layerEnd = reader.offset + byteLength

            // Skip layers with an unknown class or LOD so older builds can still read the pack.
            guard let kind = RoutePackClass(rawValue: rawClass),
                  lod == detailLOD || lod == overviewLOD
            else {
                guard reader.skip(byteLength) else { return nil }
                continue
            }

            guard geometry == 1 || geometry == 2 else { return nil }
            let isPolygon = geometry == 2
            guard isPolygon == kind.isPolygon else { return nil }

            var layerReader = ByteReader(data, offset: reader.offset, end: layerEnd)
            guard let featureCountRaw = layerReader.readVarint(),
                  featureCountRaw <= UInt64(maximumFeatures - totalFeatures)
            else { return nil }
            let featureCount = Int(featureCountRaw)
            totalFeatures += featureCount
            if line != nil { features.reserveCapacity(totalFeatures) }

            for _ in 0..<featureCount {
                var latE5 = Int64(originLat)
                var lonE5 = Int64(originLon)

                let ringCount: Int
                if isPolygon {
                    guard let rawRingCount = layerReader.readVarint(),
                          rawRingCount >= 1,
                          rawRingCount <= UInt64(maximumPoints - totalPoints)
                    else { return nil }
                    ringCount = Int(rawRingCount)
                } else {
                    ringCount = 1
                }

                var rings: [[RoutePoint]] = []
                if line != nil { rings.reserveCapacity(ringCount) }
                var featurePoints = 0
                var minX = Double.infinity
                var minY = Double.infinity
                var maxX = -Double.infinity
                var maxY = -Double.infinity

                for _ in 0..<ringCount {
                    guard let rawPointCount = layerReader.readVarint(),
                          rawPointCount <= UInt64(maximumPoints - totalPoints)
                    else { return nil }
                    let pointCount = Int(rawPointCount)
                    let minRequired = isPolygon ? 3 : 2
                    guard pointCount >= minRequired else { return nil }

                    totalPoints += pointCount
                    featurePoints += pointCount

                    var ring: [RoutePoint] = []
                    if line != nil { ring.reserveCapacity(pointCount) }

                    for _ in 0..<pointCount {
                        guard let dLat = layerReader.readZigZag(),
                              let dLon = layerReader.readZigZag()
                        else { return nil }
                        let (nextLat, latOverflow) = latE5.addingReportingOverflow(dLat)
                        let (nextLon, lonOverflow) = lonE5.addingReportingOverflow(dLon)
                        guard !latOverflow, !lonOverflow else { return nil }
                        latE5 = nextLat
                        lonE5 = nextLon

                        let geo = GeoPoint(lat: Double(latE5) / 100_000, lon: Double(lonE5) / 100_000)
                        guard EncodedPolyline.isOnEarth(geo) else { return nil }

                        if let line {
                            let projected = line.project(geo)
                            if projected.x < minX { minX = projected.x }
                            if projected.x > maxX { maxX = projected.x }
                            if projected.y < minY { minY = projected.y }
                            if projected.y > maxY { maxY = projected.y }
                            ring.append(projected)
                        }
                    }

                    if line != nil { rings.append(ring) }
                }

                if line != nil {
                    let bounds = RouteBounds(minX: minX, minY: minY, maxX: maxX, maxY: maxY)
                    features.append(Feature(
                        kind: kind, lod: lod, isPolygon: isPolygon, rings: rings, bounds: bounds, pointCount: featurePoints
                    ))
                }
            }

            guard layerReader.remaining == 0 else { return nil }
            guard reader.skip(byteLength) else { return nil }
        }

        guard reader.remaining == 0 else { return nil }

        let index = RoutePackIndex(features: features)
        return RoutePack(
            flags: flags,
            bufferM: bufferM,
            originLatE5: originLat,
            originLonE5: originLon,
            extentLatE5: extentLat,
            extentLonE5: extentLon,
            routeHash: decodedRouteHash,
            tilesetHash: decodedTilesetHash,
            features: features,
            index: index
        )
    }

    private init(
        flags: UInt8,
        bufferM: UInt16,
        originLatE5: Int32,
        originLonE5: Int32,
        extentLatE5: UInt32,
        extentLonE5: UInt32,
        routeHash: String,
        tilesetHash: String,
        features: [Feature],
        index: RoutePackIndex
    ) {
        self.flags = flags
        self.bufferM = bufferM
        self.originLatE5 = originLatE5
        self.originLonE5 = originLonE5
        self.extentLatE5 = extentLatE5
        self.extentLonE5 = extentLonE5
        self.routeHash = routeHash
        self.tilesetHash = tilesetHash
        self.features = features
        self.index = index
    }

    private static let hexDigits = Array("0123456789abcdef".utf8)

    private static func hexString(_ bytes: [UInt8]) -> String {
        var out: [UInt8] = []
        out.reserveCapacity(bytes.count * 2)
        for byte in bytes {
            out.append(hexDigits[Int(byte >> 4)])
            out.append(hexDigits[Int(byte & 0x0F)])
        }
        return String(decoding: out, as: UTF8.self)
    }
}

/// A bounds-checked little-endian binary reader over a slice of `Data`.
private struct ByteReader {
    private let data: Data
    private let base: Data.Index
    private(set) var offset: Int
    private let end: Int

    var remaining: Int { end - offset }

    init(_ data: Data, offset: Int = 0, end: Int? = nil) {
        self.data = data
        self.base = data.startIndex
        self.offset = offset
        self.end = end ?? data.count
    }

    mutating func readUInt8() -> UInt8? {
        guard remaining >= 1 else { return nil }
        let value = data[base + offset]
        offset += 1
        return value
    }

    mutating func readUInt16LE() -> UInt16? {
        guard remaining >= 2 else { return nil }
        let b0 = UInt16(data[base + offset])
        let b1 = UInt16(data[base + offset + 1])
        offset += 2
        return b0 | (b1 << 8)
    }

    mutating func readUInt32LE() -> UInt32? {
        guard remaining >= 4 else { return nil }
        let b0 = UInt32(data[base + offset])
        let b1 = UInt32(data[base + offset + 1])
        let b2 = UInt32(data[base + offset + 2])
        let b3 = UInt32(data[base + offset + 3])
        offset += 4
        return b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)
    }

    mutating func readInt32LE() -> Int32? {
        readUInt32LE().map(Int32.init(bitPattern:))
    }

    mutating func readBytes(_ count: Int) -> [UInt8]? {
        guard count >= 0, remaining >= count else { return nil }
        var out: [UInt8] = []
        out.reserveCapacity(count)
        for index in 0..<count {
            out.append(data[base + offset + index])
        }
        offset += count
        return out
    }

    mutating func skip(_ count: Int) -> Bool {
        guard count >= 0, remaining >= count else { return false }
        offset += count
        return true
    }

    mutating func readVarint() -> UInt64? {
        var result: UInt64 = 0
        var shift: UInt64 = 0
        while let byte = readUInt8() {
            if shift == 63, byte > 1 { return nil }
            result |= UInt64(byte & 0x7F) << shift
            if (byte & 0x80) == 0 { return result }
            shift += 7
            if shift > 63 { return nil }
        }
        return nil
    }

    mutating func readZigZag() -> Int64? {
        guard let raw = readVarint() else { return nil }
        return Int64(bitPattern: (raw >> 1) ^ (0 &- (raw & 1)))
    }
}
