import Foundation
import LeveretCore
import Testing

private let routePolyline = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
private let routeHash = "d1783bdef45cfcee"
private let tilesetHash = "0123456789abcdef"

private func makeRouteLine() throws -> RouteLine {
    try #require(RouteLine(encoded: routePolyline, distanceM: 5230.4))
}

private func hexToBytes(_ hex: String) -> [UInt8] {
    let chars = Array(hex.utf8)
    var bytes: [UInt8] = []
    bytes.reserveCapacity(chars.count / 2)
    func nibble(_ c: UInt8) -> UInt8 {
        switch c {
        case 48...57: c - 48
        case 97...102: c - 87
        case 65...70: c - 55
        default: 0
        }
    }
    var index = 0
    while index + 1 < chars.count {
        bytes.append((nibble(chars[index]) << 4) | nibble(chars[index + 1]))
        index += 2
    }
    return bytes
}

private func appendUInt16LE(_ value: UInt16, to bytes: inout [UInt8]) {
    bytes.append(UInt8(value & 0xFF))
    bytes.append(UInt8((value >> 8) & 0xFF))
}

private func appendUInt32LE(_ value: UInt32, to bytes: inout [UInt8]) {
    bytes.append(UInt8(value & 0xFF))
    bytes.append(UInt8((value >> 8) & 0xFF))
    bytes.append(UInt8((value >> 16) & 0xFF))
    bytes.append(UInt8((value >> 24) & 0xFF))
}

private func appendInt32LE(_ value: Int32, to bytes: inout [UInt8]) {
    appendUInt32LE(UInt32(bitPattern: value), to: &bytes)
}

private func appendVarint(_ value: UInt64, to bytes: inout [UInt8]) {
    var v = value
    while true {
        let low = UInt8(v & 0x7F)
        v >>= 7
        if v == 0 {
            bytes.append(low)
            return
        }
        bytes.append(low | 0x80)
    }
}

private func appendZigZag(_ value: Int64, to bytes: inout [UInt8]) {
    let encoded = UInt64(bitPattern: (value << 1) ^ (value >> 63))
    appendVarint(encoded, to: &bytes)
}

private struct RawLayer {
    let kind: UInt8
    let lod: UInt8
    let geometry: UInt8
    let body: [UInt8]
}

private func encodeLineLayer(
    kind: RoutePackClass, lod: UInt8 = 0, originLatE5: Int32, originLonE5: Int32, lines: [[(Int32, Int32)]]
) -> RawLayer {
    var body: [UInt8] = []
    appendVarint(UInt64(lines.count), to: &body)
    for line in lines {
        appendVarint(UInt64(line.count), to: &body)
        var prevLat = Int64(originLatE5)
        var prevLon = Int64(originLonE5)
        for (lat, lon) in line {
            appendZigZag(Int64(lat) - prevLat, to: &body)
            appendZigZag(Int64(lon) - prevLon, to: &body)
            prevLat = Int64(lat)
            prevLon = Int64(lon)
        }
    }
    return RawLayer(kind: kind.rawValue, lod: lod, geometry: 1, body: body)
}

private func encodePolygonLayer(
    kind: RoutePackClass, lod: UInt8 = 0, originLatE5: Int32, originLonE5: Int32, polygons: [[[(Int32, Int32)]]]
) -> RawLayer {
    var body: [UInt8] = []
    appendVarint(UInt64(polygons.count), to: &body)
    for rings in polygons {
        appendVarint(UInt64(rings.count), to: &body)
        var prevLat = Int64(originLatE5)
        var prevLon = Int64(originLonE5)
        for ring in rings {
            appendVarint(UInt64(ring.count), to: &body)
            for (lat, lon) in ring {
                appendZigZag(Int64(lat) - prevLat, to: &body)
                appendZigZag(Int64(lon) - prevLon, to: &body)
                prevLat = Int64(lat)
                prevLon = Int64(lon)
            }
        }
    }
    return RawLayer(kind: kind.rawValue, lod: lod, geometry: 2, body: body)
}

private func encodePack(
    version: UInt8 = 1,
    flags: UInt8 = 0,
    bufferM: UInt16 = 750,
    originLatE5: Int32 = 3_850_000,
    originLonE5: Int32 = -12_020_000,
    extentLatE5: UInt32 = 50_000,
    extentLonE5: UInt32 = 80_000,
    routeHashHex: String = routeHash,
    tilesetHashHex: String = tilesetHash,
    layers: [RawLayer]
) -> Data {
    var bytes: [UInt8] = RoutePack.magic
    bytes.append(version)
    bytes.append(flags)
    appendUInt16LE(bufferM, to: &bytes)
    appendInt32LE(originLatE5, to: &bytes)
    appendInt32LE(originLonE5, to: &bytes)
    appendUInt32LE(extentLatE5, to: &bytes)
    appendUInt32LE(extentLonE5, to: &bytes)
    bytes.append(contentsOf: hexToBytes(routeHashHex))
    bytes.append(contentsOf: hexToBytes(tilesetHashHex))
    bytes.append(UInt8(layers.count))
    for layer in layers {
        bytes.append(layer.kind)
        bytes.append(layer.lod)
        bytes.append(layer.geometry)
        appendUInt32LE(UInt32(layer.body.count), to: &bytes)
        bytes.append(contentsOf: layer.body)
    }
    return Data(bytes)
}

/// Golden LRP1 pack:
/// - version 1, flags 1, bufferM 750 (0x02EE)
/// - origin (38.50000, -120.20000), extent (0.50000, 0.80000)
/// - routeHash d1783bdef45cfcee, tilesetHash 0123456789abcdef
/// - Layer 0: path (class 7), lod 0, line, 1 feature of 2 points: (38.50010, -120.19980) -> (38.50005, -120.19970)
/// - Layer 1: waterArea (class 1), lod 1, polygon, 1 feature with 2 rings (outer + hole), deltas chained across rings
private let goldenPackHex =
    "4c525031" + "01" + "01" + "ee02" +
    "10bf3a00" + "e09648ff" + "50c30000" + "80380100" +
    "d1783bdef45cfcee" + "0123456789abcdef" + "02" +
    "07" + "00" + "01" + "06000000" + "01" + "02" + "1428" + "0914" +
    "01" + "01" + "02" + "14000000" + "01" + "02" +
    "03" + "0000" + "c80100" + "00c801" +
    "03" + "9f01b301" + "3c00" + "003c"

@Suite struct RoutePackTests {
    @Test func theGoldenPackDecodesWithExactHeaderAndProjectedPoints() throws {
        let line = try makeRouteLine()
        let golden = Data(hexToBytes(goldenPackHex))
        let pack = try #require(RoutePack(data: golden, line: line, routeHash: routeHash))

        #expect(pack.flags == 1)
        #expect(pack.didDropClasses)
        #expect(pack.bufferM == 750)
        #expect(pack.originLatE5 == 3_850_000)
        #expect(pack.originLonE5 == -12_020_000)
        #expect(pack.extentLatE5 == 50_000)
        #expect(pack.extentLonE5 == 80_000)
        #expect(pack.routeHash == routeHash)
        #expect(pack.tilesetHash == tilesetHash)
        #expect(pack.features.count == 2)

        let pathFeature = pack.features[0]
        #expect(pathFeature.kind == .path)
        #expect(pathFeature.lod == 0)
        #expect(!pathFeature.isPolygon)
        #expect(pathFeature.pointCount == 2)
        #expect(pathFeature.rings == [[
            line.project(GeoPoint(lat: 38.50010, lon: -120.19980)),
            line.project(GeoPoint(lat: 38.50005, lon: -120.19970)),
        ]])

        let waterFeature = pack.features[1]
        #expect(waterFeature.kind == .waterArea)
        #expect(waterFeature.lod == 1)
        #expect(waterFeature.isPolygon)
        #expect(waterFeature.pointCount == 6)
        #expect(waterFeature.rings == [
            [
                line.project(GeoPoint(lat: 38.50000, lon: -120.20000)),
                line.project(GeoPoint(lat: 38.50100, lon: -120.20000)),
                line.project(GeoPoint(lat: 38.50100, lon: -120.19900)),
            ],
            [
                line.project(GeoPoint(lat: 38.50020, lon: -120.19990)),
                line.project(GeoPoint(lat: 38.50050, lon: -120.19990)),
                line.project(GeoPoint(lat: 38.50050, lon: -120.19960)),
            ],
        ])

        // A Data slice with a non-zero startIndex decodes the same pack.
        let padded = Data([0xAA, 0xBB]) + golden
        let slice = padded.dropFirst(2)
        #expect(RoutePack(data: slice, line: line, routeHash: routeHash) == pack)
    }

    @Test func everyPrefixOfTheGoldenPackReturnsNilWithoutCrashing() throws {
        let line = try makeRouteLine()
        let golden = Data(hexToBytes(goldenPackHex))
        for length in 0..<golden.count {
            let prefix = golden.prefix(length)
            #expect(RoutePack(data: prefix, line: line, routeHash: routeHash) == nil)
            #expect(!RoutePack.isValid(data: prefix, routeHash: routeHash))
        }
        var withTrailing = golden
        withTrailing.append(0x00)
        #expect(RoutePack(data: withTrailing, line: line, routeHash: routeHash) == nil)
    }

    @Test func unknownClassAndUnknownLodLayersAreSkippedByByteLength() throws {
        let line = try makeRouteLine()
        let originLat: Int32 = 3_850_000
        let originLon: Int32 = -12_020_000
        let knownRoad = encodeLineLayer(
            kind: .roadMajor, lod: 0, originLatE5: originLat, originLonE5: originLon,
            lines: [[(originLat + 10, originLon + 10), (originLat + 20, originLon + 25)]]
        )
        let unknownClass = RawLayer(kind: 99, lod: 0, geometry: 1, body: [0xFF, 0xFE, 0xFD, 0xFC])
        let unknownLod = RawLayer(kind: RoutePackClass.path.rawValue, lod: 2, geometry: 1, body: [0x01, 0x02, 0x03])
        let knownWoods = encodePolygonLayer(
            kind: .woods, lod: 1, originLatE5: originLat, originLonE5: originLon,
            polygons: [[[(originLat, originLon), (originLat + 50, originLon), (originLat + 50, originLon + 50)]]]
        )

        let data = encodePack(layers: [unknownClass, knownRoad, unknownLod, knownWoods])
        let pack = try #require(RoutePack(data: data, line: line, routeHash: routeHash))
        #expect(pack.features.map(\.kind) == [.roadMajor, .woods])
        #expect(pack.features.map(\.lod) == [0, 1])
    }

    @Test func wrongVersionWrongHashAndOversizeFileReturnNil() throws {
        let line = try makeRouteLine()
        let golden = Data(hexToBytes(goldenPackHex))

        var version2 = golden
        version2[4] = 2
        #expect(RoutePack(data: version2, line: line, routeHash: routeHash) == nil)

        var version0 = golden
        version0[4] = 0
        #expect(RoutePack(data: version0, line: line, routeHash: routeHash) == nil)

        var badMagic = golden
        badMagic[3] = UInt8(ascii: "2")
        #expect(RoutePack(data: badMagic, line: line, routeHash: routeHash) == nil)

        #expect(RoutePack(data: golden, line: line, routeHash: "0000000000000000") == nil)
        #expect(RoutePack(data: golden, line: line, routeHash: "not-a-hash") == nil)

        let oversize = Data(repeating: 0, count: RoutePack.maximumBytes + 1)
        #expect(RoutePack(data: oversize, line: line, routeHash: routeHash) == nil)
        #expect(!RoutePack.isValid(data: oversize, routeHash: routeHash))
    }

    @Test func malformedAndAdversarialPayloadsReturnNilSafely() throws {
        let line = try makeRouteLine()

        // Claims 1,000,000 features in a 4-byte layer body.
        var hugeFeaturesBody: [UInt8] = []
        appendVarint(1_000_000, to: &hugeFeaturesBody)
        let hugeFeatures = encodePack(layers: [RawLayer(kind: 7, lod: 0, geometry: 1, body: hugeFeaturesBody)])
        #expect(RoutePack(data: hugeFeatures, line: line, routeHash: routeHash) == nil)

        // Claims 1,000,000 points in one line feature.
        var hugePointsBody: [UInt8] = []
        appendVarint(1, to: &hugePointsBody)
        appendVarint(1_000_000, to: &hugePointsBody)
        let hugePoints = encodePack(layers: [RawLayer(kind: 7, lod: 0, geometry: 1, body: hugePointsBody)])
        #expect(RoutePack(data: hugePoints, line: line, routeHash: routeHash) == nil)

        // Unknown geometry type (3) on a known class.
        let badGeometry = encodePack(layers: [RawLayer(kind: 7, lod: 0, geometry: 3, body: [0])])
        #expect(RoutePack(data: badGeometry, line: line, routeHash: routeHash) == nil)

        // Known line class (path) encoded with polygon geometry (2) is refused.
        let pathAsPolygon = encodePolygonLayer(
            kind: .path, originLatE5: 3_850_000, originLonE5: -12_020_000,
            polygons: [[[(3_850_000, -12_020_000), (3_850_010, -12_020_000), (3_850_010, -12_020_010)]]]
        )
        #expect(RoutePack(data: encodePack(layers: [pathAsPolygon]), line: line, routeHash: routeHash) == nil)

        // Known polygon class (waterArea) encoded with line geometry (1) is refused.
        let waterAsLine = encodeLineLayer(
            kind: .waterArea, originLatE5: 3_850_000, originLonE5: -12_020_000,
            lines: [[(3_850_000, -12_020_000), (3_850_010, -12_020_010)]]
        )
        #expect(RoutePack(data: encodePack(layers: [waterAsLine]), line: line, routeHash: routeHash) == nil)

        // Line with only 1 point.
        let shortLine = encodeLineLayer(
            kind: .path, originLatE5: 3_850_000, originLonE5: -12_020_000,
            lines: [[(3_850_000, -12_020_000)]]
        )
        #expect(RoutePack(data: encodePack(layers: [shortLine]), line: line, routeHash: routeHash) == nil)

        // Polygon ring with only 2 points.
        let shortPoly = encodePolygonLayer(
            kind: .waterArea, originLatE5: 3_850_000, originLonE5: -12_020_000,
            polygons: [[[(3_850_000, -12_020_000), (3_850_010, -12_020_000)]]]
        )
        #expect(RoutePack(data: encodePack(layers: [shortPoly]), line: line, routeHash: routeHash) == nil)

        // Overlong varint (> 10 bytes with continuation bits set).
        let overlongVarint = encodePack(layers: [RawLayer(kind: 7, lod: 0, geometry: 1, body: Array(repeating: 0x80, count: 12))])
        #expect(RoutePack(data: overlongVarint, line: line, routeHash: routeHash) == nil)

        // Extra unread byte inside a known layer's byteLength.
        let validLayer = encodeLineLayer(
            kind: .path, originLatE5: 3_850_000, originLonE5: -12_020_000,
            lines: [[(3_850_000, -12_020_000), (3_850_010, -12_020_010)]]
        )
        let extraByteLayer = RawLayer(kind: validLayer.kind, lod: validLayer.lod, geometry: validLayer.geometry, body: validLayer.body + [0x00])
        #expect(RoutePack(data: encodePack(layers: [extraByteLayer]), line: line, routeHash: routeHash) == nil)

        // Delta pushes latitude past 90 degrees.
        var offEarthBody: [UInt8] = []
        appendVarint(1, to: &offEarthBody)
        appendVarint(2, to: &offEarthBody)
        appendZigZag(10_000_000, to: &offEarthBody)
        appendZigZag(0, to: &offEarthBody)
        appendZigZag(0, to: &offEarthBody)
        appendZigZag(0, to: &offEarthBody)
        let offEarth = encodePack(layers: [RawLayer(kind: 7, lod: 0, geometry: 1, body: offEarthBody)])
        #expect(RoutePack(data: offEarth, line: line, routeHash: routeHash) == nil)
    }
}
