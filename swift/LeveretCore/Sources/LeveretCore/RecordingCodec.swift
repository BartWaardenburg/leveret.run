import Foundation

/// Errors thrown when encoding or decoding a versioned Leveret watch recording (`LVRR`).
public enum RecordingCodecError: Error, Equatable, Sendable {
    case truncatedHeader
    case invalidMagic
    case unsupportedVersion(UInt8)
    case unsupportedCompression(UInt8)
    case headerExceedsBuffer
    case invalidHeaderJSON
    case truncatedColumnData
    case invalidColumnMagic
    case unsupportedColumnVersion(UInt8)
    case zeroColumnScale(UInt8)
    case varintOverflow
    case mismatchedColumnLength(expected: Int, actual: Int)
    case sampleCountExceedsLimit(Int)
    case stepEventCountExceedsLimit(Int)
    case emptyColumnsForNonZeroSamples
}

/// Source of running power in a watch recording.
public enum RecordingPowerSource: String, Codable, Equatable, Sendable {
    case pod
    case watch
}

/// Training family of the prepared run behind a recording.
public enum RecordingFamily: String, Codable, Equatable, Sendable, CaseIterable {
    case easy
    case reps
    case long
    case steadyHard = "steady_hard"
    case test
}

/// Role of a step in a recorded workout.
public enum RecordingStepKind: String, Codable, Equatable, Sendable {
    case warmUp
    case work
    case recovery
    case coolDown
}

/// Target of a recorded workout step.
public enum RecordingStepTarget: Codable, Equatable, Sendable {
    case power(minWatts: Double, maxWatts: Double)
    case pace(minSecondsPerKilometer: Double, maxSecondsPerKilometer: Double)
    case heartRate(minBeatsPerMinute: Double, maxBeatsPerMinute: Double)
    case none

    private enum CodingKeys: String, CodingKey {
        case type
        case minWatts
        case maxWatts
        case minSecondsPerKilometer
        case maxSecondsPerKilometer
        case minBeatsPerMinute
        case maxBeatsPerMinute
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "power":
            self = .power(
                minWatts: try container.decode(Double.self, forKey: .minWatts),
                maxWatts: try container.decode(Double.self, forKey: .maxWatts)
            )
        case "pace":
            self = .pace(
                minSecondsPerKilometer: try container.decode(Double.self, forKey: .minSecondsPerKilometer),
                maxSecondsPerKilometer: try container.decode(Double.self, forKey: .maxSecondsPerKilometer)
            )
        case "heartRate":
            self = .heartRate(
                minBeatsPerMinute: try container.decode(Double.self, forKey: .minBeatsPerMinute),
                maxBeatsPerMinute: try container.decode(Double.self, forKey: .maxBeatsPerMinute)
            )
        case "none":
            self = .none
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unknown step target type: \(type)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .power(let minWatts, let maxWatts):
            try container.encode("power", forKey: .type)
            try container.encode(minWatts, forKey: .minWatts)
            try container.encode(maxWatts, forKey: .maxWatts)
        case .pace(let minSec, let maxSec):
            try container.encode("pace", forKey: .type)
            try container.encode(minSec, forKey: .minSecondsPerKilometer)
            try container.encode(maxSec, forKey: .maxSecondsPerKilometer)
        case .heartRate(let minBpm, let maxBpm):
            try container.encode("heartRate", forKey: .type)
            try container.encode(minBpm, forKey: .minBeatsPerMinute)
            try container.encode(maxBpm, forKey: .maxBeatsPerMinute)
        case .none:
            try container.encode("none", forKey: .type)
        }
    }
}

/// One step transition recorded by the watch during a run.
public struct RecordingStepEvent: Codable, Equatable, Sendable {
    public let stepIndex: Int
    public let name: String
    public let kind: RecordingStepKind
    /// `true` for a lap of a run without a plan, or `nil` for a step of a plan. The encoder omits the key when it is `nil`.
    /// The kind of a lap is `work`, so a server that does not know this key still accepts it.
    public let isLap: Bool?
    public let startedAtSec: Int
    public let endedAtSec: Int
    public let target: RecordingStepTarget
    public let plannedDurationSec: Double?
    public let plannedDistanceM: Double?

    public init(
        stepIndex: Int,
        name: String,
        kind: RecordingStepKind,
        isLap: Bool? = nil,
        startedAtSec: Int,
        endedAtSec: Int,
        target: RecordingStepTarget,
        plannedDurationSec: Double? = nil,
        plannedDistanceM: Double? = nil
    ) {
        self.stepIndex = stepIndex
        self.name = name
        self.kind = kind
        self.isLap = isLap
        self.startedAtSec = startedAtSec
        self.endedAtSec = endedAtSec
        self.target = target
        self.plannedDurationSec = plannedDurationSec
        self.plannedDistanceM = plannedDistanceM
    }
}

/// JSON header embedded in a version 1 Leveret watch recording file (`LVRR`).
public struct RecordingHeader: Codable, Equatable, Sendable {
    public let version: Int
    public let runId: String
    public let preparedRunId: String?
    /// The family of the prepared run, or `nil` for an unstructured run. The encoder omits the key when it is `nil`.
    public let family: RecordingFamily?
    public let powerSource: RecordingPowerSource
    public let device: String
    public let startedAt: Int64
    /// The IANA time zone of the watch at the start, or `nil` in a recording without a zone. The encoder omits the key when it is `nil`.
    public let timeZone: String?
    public let sampleRateHz: Int
    public let columns: [String]
    public let stepEvents: [RecordingStepEvent]

    public init(
        version: Int = 1,
        runId: String,
        preparedRunId: String?,
        family: RecordingFamily? = nil,
        powerSource: RecordingPowerSource,
        device: String,
        startedAt: Int64,
        timeZone: String? = nil,
        sampleRateHz: Int = 1,
        columns: [String],
        stepEvents: [RecordingStepEvent]
    ) {
        self.version = version
        self.runId = runId
        self.preparedRunId = preparedRunId
        self.family = family
        self.powerSource = powerSource
        self.device = device
        self.startedAt = startedAt
        self.timeZone = timeZone
        self.sampleRateHz = sampleRateHz
        self.columns = columns
        self.stepEvents = stepEvents
    }

    private enum CodingKeys: String, CodingKey {
        case version, runId, preparedRunId, family, powerSource, device, startedAt, timeZone, sampleRateHz, columns, stepEvents
    }

    /// Writes `preparedRunId` as an explicit `null` for an unstructured run. The TypeScript
    /// `RecordingHeader` schema requires the key. The encoder omits `family` and `timeZone` when they are `nil`.
    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(runId, forKey: .runId)
        try container.encode(preparedRunId, forKey: .preparedRunId)
        try container.encodeIfPresent(family, forKey: .family)
        try container.encode(powerSource, forKey: .powerSource)
        try container.encode(device, forKey: .device)
        try container.encode(startedAt, forKey: .startedAt)
        try container.encodeIfPresent(timeZone, forKey: .timeZone)
        try container.encode(sampleRateHz, forKey: .sampleRateHz)
        try container.encode(columns, forKey: .columns)
        try container.encode(stepEvents, forKey: .stepEvents)
    }
}

/// 1 Hz sample columns matching `RunSampleColumns` in `@leveret/ingest`.
public struct RecordingSampleColumns: Codable, Equatable, Sendable {
    public let elapsedSec: [Int]
    public let powerW: [Double?]
    public let heartRateBpm: [Double?]
    public let speedMps: [Double?]
    public let cadenceSpm: [Double?]
    public let altitudeM: [Double?]
    public let distanceM: [Double?]
    public let lat: [Double?]
    public let lon: [Double?]
    public let formPowerW: [Double?]?
    public let legSpringStiffness: [Double?]?
    public let airPowerW: [Double?]?
    public let temperatureC: [Double?]?

    public init(
        elapsedSec: [Int],
        powerW: [Double?],
        heartRateBpm: [Double?],
        speedMps: [Double?],
        cadenceSpm: [Double?],
        altitudeM: [Double?],
        distanceM: [Double?],
        lat: [Double?],
        lon: [Double?],
        formPowerW: [Double?]? = nil,
        legSpringStiffness: [Double?]? = nil,
        airPowerW: [Double?]? = nil,
        temperatureC: [Double?]? = nil
    ) {
        self.elapsedSec = elapsedSec
        self.powerW = powerW
        self.heartRateBpm = heartRateBpm
        self.speedMps = speedMps
        self.cadenceSpm = cadenceSpm
        self.altitudeM = altitudeM
        self.distanceM = distanceM
        self.lat = lat
        self.lon = lon
        self.formPowerW = formPowerW
        self.legSpringStiffness = legSpringStiffness
        self.airPowerW = airPowerW
        self.temperatureC = temperatureC
    }
}

/// Decoded version 1 watch recording.
public struct WatchRecording: Equatable, Sendable {
    public let header: RecordingHeader
    public let samples: RecordingSampleColumns

    public init(header: RecordingHeader, samples: RecordingSampleColumns) {
        self.header = header
        self.samples = samples
    }
}

/// Pure Foundation encoder and decoder for the version 1 Leveret recording format (`LVRR`).
public enum RecordingCodec {
    public static let formatVersion: UInt8 = 1
    public static let maxSampleCount: Int = 86_400
    /// Shared step-event limit with `MAX_STEP_EVENTS` in `@leveret/ingest`.
    public static let maxStepEvents: Int = 2_000
    private static let containerMagic: [UInt8] = [0x4C, 0x56, 0x52, 0x52] // "LVRR"
    private static let columnMagic: [UInt8] = [0x4C, 0x56, 0x52, 0x43] // "LVRC"
    private static let columnFormatVersion: UInt8 = 1
    private static let containerHeaderBytes = 10
    private static let columnHeaderBytes = 11
    private static let compressionNone: UInt8 = 0

    private struct ColumnSpec {
        let id: UInt8
        let scale: UInt32
        let optional: Bool
        let values: [Double?]
    }

    /// Encodes a watch recording into uncompressed `LVRR` container bytes.
    public static func encode(_ recording: WatchRecording) throws -> Data {
        guard recording.header.version == Int(formatVersion) else {
            throw RecordingCodecError.unsupportedVersion(UInt8(clamping: recording.header.version))
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let headerData = try encoder.encode(recording.header)
        let bodyBytes = try encodeColumnsRaw(recording.samples)

        let headerLen = UInt32(headerData.count)
        var out = Data(capacity: containerHeaderBytes + headerData.count + bodyBytes.count)
        out.append(contentsOf: containerMagic)
        out.append(formatVersion)
        out.append(compressionNone)
        appendUInt32LE(&out, headerLen)
        out.append(headerData)
        out.append(contentsOf: bodyBytes)
        return out
    }

    /// The start of a recording in milliseconds since 1970, with the time zone of the watch at that moment.
    public struct Start: Hashable, Sendable {
        public let epochMs: Int64
        /// The zone of the recording, or `nil` when the recording names none.
        public let timeZone: TimeZone?
    }

    /// The largest header that ``start(ofFileAt:)`` reads. The header of a run of 999 steps is smaller.
    private static let maxHeaderBytes = 1_000_000

    /// Reads only the header of the recording at `url`, or returns `nil` for a file that is no recording.
    static func start(ofFileAt url: URL) -> Start? {
        guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? file.close() }
        guard let prefix = try? file.read(upToCount: containerHeaderBytes).map({ [UInt8]($0) }),
              prefix.count == containerHeaderBytes, Array(prefix[0..<4]) == containerMagic, prefix[4] == formatVersion
        else { return nil }
        let length = Int(readUInt32LE(prefix, offset: 6))
        guard length <= maxHeaderBytes, let json = try? file.read(upToCount: length),
              let header = try? JSONDecoder().decode(RecordingHeader.self, from: json)
        else { return nil }
        return Start(epochMs: header.startedAt, timeZone: header.timeZone.flatMap(TimeZone.init(identifier:)))
    }

    /// Decodes an `LVRR` container into a `WatchRecording`.
    public static func decode(_ data: Data) throws -> WatchRecording {
        let bytes = [UInt8](data)
        guard bytes.count >= containerHeaderBytes else {
            throw RecordingCodecError.truncatedHeader
        }
        guard Array(bytes[0..<4]) == containerMagic else {
            throw RecordingCodecError.invalidMagic
        }
        let version = bytes[4]
        guard version == formatVersion else {
            throw RecordingCodecError.unsupportedVersion(version)
        }
        let compression = bytes[5]
        guard compression == compressionNone else {
            throw RecordingCodecError.unsupportedCompression(compression)
        }
        let headerLen = Int(readUInt32LE(bytes, offset: 6))
        let bodyOffset = containerHeaderBytes + headerLen
        guard bodyOffset <= bytes.count else {
            throw RecordingCodecError.headerExceedsBuffer
        }

        let headerSlice = Data(bytes[containerHeaderBytes..<bodyOffset])
        let header: RecordingHeader
        do {
            header = try JSONDecoder().decode(RecordingHeader.self, from: headerSlice)
        } catch {
            throw RecordingCodecError.invalidHeaderJSON
        }
        guard header.version == Int(formatVersion) else {
            throw RecordingCodecError.unsupportedVersion(UInt8(clamping: header.version))
        }
        guard header.stepEvents.count <= maxStepEvents else {
            throw RecordingCodecError.stepEventCountExceedsLimit(header.stepEvents.count)
        }

        let samples = try decodeColumnsRaw(Array(bytes[bodyOffset..<bytes.count]))
        return WatchRecording(header: header, samples: samples)
    }

    private static func encodeColumnsRaw(_ columns: RecordingSampleColumns) throws -> [UInt8] {
        let sampleCount = columns.elapsedSec.count
        let specs: [ColumnSpec] = [
            ColumnSpec(id: 0, scale: 1, optional: false, values: columns.elapsedSec.map { Double($0) }),
            ColumnSpec(id: 1, scale: 1, optional: false, values: columns.powerW),
            ColumnSpec(id: 2, scale: 1, optional: false, values: columns.heartRateBpm),
            ColumnSpec(id: 3, scale: 1000, optional: false, values: columns.speedMps),
            ColumnSpec(id: 4, scale: 1, optional: false, values: columns.cadenceSpm),
            ColumnSpec(id: 5, scale: 10, optional: false, values: columns.altitudeM),
            ColumnSpec(id: 6, scale: 10, optional: false, values: columns.distanceM),
            ColumnSpec(id: 7, scale: 100_000, optional: false, values: columns.lat),
            ColumnSpec(id: 8, scale: 100_000, optional: false, values: columns.lon),
            ColumnSpec(id: 9, scale: 1, optional: true, values: columns.formPowerW ?? []),
            ColumnSpec(id: 10, scale: 100, optional: true, values: columns.legSpringStiffness ?? []),
            ColumnSpec(id: 11, scale: 1, optional: true, values: columns.airPowerW ?? []),
            ColumnSpec(id: 12, scale: 10, optional: true, values: columns.temperatureC ?? []),
        ]

        var active: [ColumnSpec] = []
        for spec in specs {
            if spec.optional && spec.values.isEmpty {
                continue
            }
            if spec.values.count != sampleCount {
                throw RecordingCodecError.mismatchedColumnLength(
                    expected: sampleCount,
                    actual: spec.values.count
                )
            }
            if spec.optional && !spec.values.contains(where: { $0 != nil }) {
                continue
            }
            active.append(spec)
        }

        var out: [UInt8] = []
        out.append(contentsOf: columnMagic)
        out.append(columnFormatVersion)
        out.append(0)
        appendUInt32LE(&out, UInt32(sampleCount))
        out.append(UInt8(active.count))

        let maskBytes = (sampleCount + 7) / 8
        for column in active {
            out.append(column.id)
            appendUInt32LE(&out, column.scale)
            let maskStart = out.count
            out.append(contentsOf: repeatElement(UInt8(0), count: maskBytes))
            var previous: Int32 = 0
            for i in 0..<sampleCount {
                if let value = column.values[i], value.isFinite {
                    let byteIndex = maskStart + (i >> 3)
                    out[byteIndex] |= UInt8(1 << (i & 7))
                    let scaledDouble = (value * Double(column.scale)).rounded()
                    let clamped = min(max(scaledDouble, Double(Int32.min)), Double(Int32.max))
                    let scaled = Int32(clamped)
                    let delta = scaled &- previous
                    pushVarint(&out, zigzagEncode(delta))
                    previous = scaled
                }
            }
        }
        return out
    }

    private static func decodeColumnsRaw(_ raw: [UInt8]) throws -> RecordingSampleColumns {
        guard raw.count >= columnHeaderBytes else {
            throw RecordingCodecError.truncatedColumnData
        }
        guard Array(raw[0..<4]) == columnMagic else {
            throw RecordingCodecError.invalidColumnMagic
        }
        let version = raw[4]
        guard version == columnFormatVersion else {
            throw RecordingCodecError.unsupportedColumnVersion(version)
        }
        let sampleCount = Int(readUInt32LE(raw, offset: 6))
        let columnCount = Int(raw[10])
        guard sampleCount <= maxSampleCount else {
            throw RecordingCodecError.sampleCountExceedsLimit(sampleCount)
        }
        guard !(sampleCount > 0 && columnCount == 0) else {
            throw RecordingCodecError.emptyColumnsForNonZeroSamples
        }
        let maskBytes = (sampleCount + 7) / 8

        var decodedById: [UInt8: [Double?]] = [:]
        var cursor = columnHeaderBytes
        for _ in 0..<columnCount {
            guard cursor + 5 + maskBytes <= raw.count else {
                throw RecordingCodecError.truncatedColumnData
            }
            let columnId = raw[cursor]
            let scale = readUInt32LE(raw, offset: cursor + 1)
            guard scale > 0 else {
                throw RecordingCodecError.zeroColumnScale(columnId)
            }
            let maskStart = cursor + 5
            cursor = maskStart + maskBytes
            var values = Array<Double?>(repeating: nil, count: sampleCount)
            var previous: Int32 = 0
            for i in 0..<sampleCount {
                let maskByte = raw[maskStart + (i >> 3)]
                if (maskByte & UInt8(1 << (i & 7))) != 0 {
                    let (encoded, nextCursor) = try readVarint(raw, offset: cursor)
                    cursor = nextCursor
                    let scaled = previous &+ zigzagDecode(encoded)
                    previous = scaled
                    values[i] = Double(scaled) / Double(scale)
                }
            }
            decodedById[columnId] = values
        }

        let empty = Array<Double?>(repeating: nil, count: sampleCount)
        let elapsedSec: [Int]
        if let rawElapsed = decodedById[0] {
            elapsedSec = rawElapsed.enumerated().map { idx, val in
                if let val {
                    return Int(val.rounded())
                }
                return idx
            }
        } else {
            elapsedSec = Array(0..<sampleCount)
        }

        return RecordingSampleColumns(
            elapsedSec: elapsedSec,
            powerW: decodedById[1] ?? empty,
            heartRateBpm: decodedById[2] ?? empty,
            speedMps: decodedById[3] ?? empty,
            cadenceSpm: decodedById[4] ?? empty,
            altitudeM: decodedById[5] ?? empty,
            distanceM: decodedById[6] ?? empty,
            lat: decodedById[7] ?? empty,
            lon: decodedById[8] ?? empty,
            formPowerW: decodedById[9],
            legSpringStiffness: decodedById[10],
            airPowerW: decodedById[11],
            temperatureC: decodedById[12]
        )
    }

    private static func zigzagEncode(_ value: Int32) -> UInt32 {
        UInt32(bitPattern: (value << 1) ^ (value >> 31))
    }

    private static func zigzagDecode(_ value: UInt32) -> Int32 {
        Int32(bitPattern: (value >> 1) ^ (0 &- (value & 1)))
    }

    private static func pushVarint(_ out: inout [UInt8], _ value: UInt32) {
        var remaining = value
        while remaining >= 0x80 {
            out.append(UInt8((remaining & 0x7F) | 0x80))
            remaining >>= 7
        }
        out.append(UInt8(remaining))
    }

    private static func readVarint(_ bytes: [UInt8], offset: Int) throws -> (UInt32, Int) {
        var result: UInt32 = 0
        var shift: UInt32 = 0
        var cursor = offset
        while cursor < bytes.count {
            let byte = bytes[cursor]
            cursor += 1
            result |= UInt32(byte & 0x7F) << shift
            if (byte & 0x80) == 0 {
                return (result, cursor)
            }
            shift += 7
            if shift > 35 {
                throw RecordingCodecError.varintOverflow
            }
        }
        throw RecordingCodecError.truncatedColumnData
    }

    private static func appendUInt32LE(_ data: inout Data, _ value: UInt32) {
        data.append(UInt8(value & 0xFF))
        data.append(UInt8((value >> 8) & 0xFF))
        data.append(UInt8((value >> 16) & 0xFF))
        data.append(UInt8((value >> 24) & 0xFF))
    }

    private static func appendUInt32LE(_ bytes: inout [UInt8], _ value: UInt32) {
        bytes.append(UInt8(value & 0xFF))
        bytes.append(UInt8((value >> 8) & 0xFF))
        bytes.append(UInt8((value >> 16) & 0xFF))
        bytes.append(UInt8((value >> 24) & 0xFF))
    }

    private static func readUInt32LE(_ bytes: [UInt8], offset: Int) -> UInt32 {
        UInt32(bytes[offset])
            | (UInt32(bytes[offset + 1]) << 8)
            | (UInt32(bytes[offset + 2]) << 16)
            | (UInt32(bytes[offset + 3]) << 24)
    }
}
