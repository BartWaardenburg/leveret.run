import Foundation
import LeveretCore
import Testing

private struct WatchRecordingVector: Codable {
    let header: RecordingHeader
    let samples: RecordingSampleColumns
    let encodedBase64: String
    let sha256: String
}

private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/watch-recording.json")

@Test func decodesSharedWatchRecordingVectorIdentically() throws {
    let data = try Data(contentsOf: vectorURL)
    let vector = try JSONDecoder().decode(WatchRecordingVector.self, from: data)
    let binary = try #require(Data(base64Encoded: vector.encodedBase64))

    let decoded = try RecordingCodec.decode(binary)
    #expect(decoded.header == vector.header)
    #expect(decoded.samples == vector.samples)

    let reencoded = try RecordingCodec.encode(decoded)
    let roundTripped = try RecordingCodec.decode(reencoded)
    #expect(roundTripped == decoded)
}

@Test func rejectsInvalidMagicVersionAndCompression() {
    #expect(throws: RecordingCodecError.truncatedHeader) {
        try RecordingCodec.decode(Data([0x4C, 0x56]))
    }
    #expect(throws: RecordingCodecError.invalidMagic) {
        try RecordingCodec.decode(Data([0, 0, 0, 0, 1, 0, 0, 0, 0, 0]))
    }
    #expect(throws: RecordingCodecError.unsupportedVersion(2)) {
        try RecordingCodec.decode(Data([0x4C, 0x56, 0x52, 0x52, 2, 0, 0, 0, 0, 0]))
    }
    #expect(throws: RecordingCodecError.unsupportedCompression(9)) {
        try RecordingCodec.decode(Data([0x4C, 0x56, 0x52, 0x52, 1, 9, 0, 0, 0, 0]))
    }
}

@Test func rejectsMismatchedColumnLengthsOnEncode() {
    let header = RecordingHeader(
        runId: "run-bad",
        preparedRunId: nil,
        powerSource: .watch,
        device: "Apple Watch",
        startedAt: 1_797_408_000_000,
        columns: ["elapsedSec", "powerW"],
        stepEvents: []
    )
    let samples = RecordingSampleColumns(
        elapsedSec: [0, 1],
        powerW: [200],
        heartRateBpm: [140, 141],
        speedMps: [3.2, 3.2],
        cadenceSpm: [176, 176],
        altitudeM: [10, 10],
        distanceM: [0, 3.2],
        lat: [nil, nil],
        lon: [nil, nil]
    )
    #expect(throws: RecordingCodecError.mismatchedColumnLength(expected: 2, actual: 1)) {
        try RecordingCodec.encode(WatchRecording(header: header, samples: samples))
    }
}

@Test func rejectsSampleCountExceedingLimit() throws {
    let header = RecordingHeader(
        runId: "run-dos",
        preparedRunId: nil,
        powerSource: .pod,
        device: "Apple Watch",
        startedAt: 1_797_408_000_000,
        columns: ["elapsedSec"],
        stepEvents: []
    )
    let headerData = try JSONEncoder().encode(header)
    var packet: [UInt8] = [0x4C, 0x56, 0x52, 0x52, 1, 0]
    let headerLen = UInt32(headerData.count)
    packet.append(UInt8(headerLen & 0xFF))
    packet.append(UInt8((headerLen >> 8) & 0xFF))
    packet.append(UInt8((headerLen >> 16) & 0xFF))
    packet.append(UInt8((headerLen >> 24) & 0xFF))
    packet.append(contentsOf: headerData)
    // LVRC header with sampleCount = 10_000_000 (0x00989680 LE) and columnCount = 0
    packet.append(contentsOf: [0x4C, 0x56, 0x52, 0x43, 1, 1, 0x80, 0x96, 0x98, 0x00, 0])

    #expect(throws: RecordingCodecError.sampleCountExceedsLimit(10_000_000)) {
        try RecordingCodec.decode(Data(packet))
    }
}

@Test func theHeaderHoldsTheTimeZoneOfTheWatchOrNoKey() throws {
    let samples = RecordingSampleColumns(
        elapsedSec: [], powerW: [], heartRateBpm: [], speedMps: [], cadenceSpm: [], altitudeM: [], distanceM: [], lat: [], lon: []
    )
    for zone in ["Europe/Amsterdam", nil] {
        let header = RecordingHeader(
            runId: "run-zone", preparedRunId: nil, powerSource: .watch, device: "Apple Watch", startedAt: 1_797_408_000_000,
            timeZone: zone, columns: [], stepEvents: []
        )
        let data = try RecordingCodec.encode(WatchRecording(header: header, samples: samples))
        #expect(try RecordingCodec.decode(data).header.timeZone == zone)
        #expect((data.range(of: Data("timeZone".utf8)) != nil) == (zone != nil))
    }
}

@Test func rejectsStepEventCountExceedingLimit() throws {
    let samples = RecordingSampleColumns(
        elapsedSec: [0], powerW: [200], heartRateBpm: [140], speedMps: [3.2], cadenceSpm: [176],
        altitudeM: [10], distanceM: [0], lat: [nil], lon: [nil]
    )
    func encode(stepEventCount: Int) throws -> Data {
        let events = (0..<stepEventCount).map { index in
            RecordingStepEvent(
                stepIndex: index, name: "Lap \(index + 1)", kind: .work, isLap: true,
                startedAtSec: 0, endedAtSec: 1, target: .none
            )
        }
        let header = RecordingHeader(
            runId: "run-steps", preparedRunId: nil, powerSource: .watch, device: "Apple Watch",
            startedAt: 1_797_408_000_000, columns: ["elapsedSec"], stepEvents: events
        )
        return try RecordingCodec.encode(WatchRecording(header: header, samples: samples))
    }

    let atLimit = try encode(stepEventCount: RecordingCodec.maxStepEvents)
    #expect(try RecordingCodec.decode(atLimit).header.stepEvents.count == RecordingCodec.maxStepEvents)

    let overLimit = try encode(stepEventCount: RecordingCodec.maxStepEvents + 1)
    #expect(throws: RecordingCodecError.stepEventCountExceedsLimit(RecordingCodec.maxStepEvents + 1)) {
        try RecordingCodec.decode(overLimit)
    }
}
