import Foundation
import LeveretCore
import Testing

/// The shared vector `packages/contract/vectors/watch-recorder-steps.json`. The TypeScript test in
/// `packages/ingest/test/recording.test.ts` decodes the same bytes and expects the same step numbers.
private struct RecorderVector: Decodable {
    struct Sample: Decodable {
        let elapsedSec: Double
        let distanceM: Double
        let powerW: Double?
        let heartRateBpm: Double?
    }

    struct Expected: Decodable, Equatable {
        let stepIndex: Int
        let startedAtSec: Int
        let endedAtSec: Int
        let actualAvgPowerW: Double?
        let actualAvgHrBpm: Double?
        let actualDistanceM: Double
    }

    struct Case: Decodable {
        let name: String
        let preparedRunId: String?
        let stepSeconds: [Double]
        let samples: [Sample]
        let expected: [Expected]
        let encodedBase64: String
    }

    let runId: String
    let device: String
    let startedAt: Int64
    let powerSource: RecordingPowerSource
    let cases: [Case]
}

private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/watch-recorder-steps.json")

private func loadVector() throws -> RecorderVector {
    try JSONDecoder().decode(RecorderVector.self, from: Data(contentsOf: vectorURL))
}

private func record(_ vector: RecorderVector, _ testCase: RecorderVector.Case) throws -> FinishedWatchRun {
    let steps = testCase.stepSeconds.enumerated().map { index, seconds in
        PreparedStep(name: "Step \(index + 1)", kind: .work, end: .time(seconds: seconds), target: .none)
    }
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(
            runId: vector.runId,
            preparedRunId: testCase.preparedRunId,
            family: nil,
            powerSource: vector.powerSource,
            device: vector.device,
            startedAt: vector.startedAt
        ),
        steps: steps
    )
    for sample in testCase.samples {
        recorder.record(
            WatchRunSample(
                elapsedSec: sample.elapsedSec,
                distanceM: sample.distanceM,
                powerW: sample.powerW,
                heartRateBpm: sample.heartRateBpm
            )
        )
    }
    return try recorder.finish()
}

@Test func recorderStepNumbersMatchTheSharedVector() throws {
    let vector = try loadVector()
    #expect(vector.cases.count == 3)
    for testCase in vector.cases {
        let finished = try record(vector, testCase)
        let actual = finished.steps.map {
            RecorderVector.Expected(
                stepIndex: $0.stepIndex,
                startedAtSec: $0.startedAtSec,
                endedAtSec: $0.endedAtSec,
                actualAvgPowerW: $0.actualAvgPowerW,
                actualAvgHrBpm: $0.actualAvgHrBpm,
                actualDistanceM: $0.actualDistanceM
            )
        }
        #expect(actual == testCase.expected, "\(testCase.name)")
    }
}

@Test func recorderBytesMatchTheSharedVector() throws {
    let vector = try loadVector()
    for testCase in vector.cases {
        let finished = try record(vector, testCase)
        #expect(finished.data.base64EncodedString() == testCase.encodedBase64, "\(testCase.name)")
    }
}

@Test func unstructuredHeaderWritesAnExplicitNullPreparedRunId() throws {
    let vector = try loadVector()
    let testCase = try #require(vector.cases.first { $0.preparedRunId == nil })
    let finished = try record(vector, testCase)
    let headerData = try JSONEncoder().encode(finished.recording.header)
    let header = try #require(String(data: headerData, encoding: .utf8))
    #expect(header.contains("\"preparedRunId\":null"))
    #expect(!header.contains("\"family\""))
    #expect(try RecordingCodec.decode(finished.data).header.preparedRunId == nil)
}
