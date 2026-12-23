import Foundation
import LeveretCore
import Testing

/// The shared vector `packages/contract/vectors/run-in-target.json`. `packages/ingest/test/recording.test.ts` and
/// `apps/web/test/inTargetVector.test.ts` read the same cases, so each client shows the same share for one run.
private struct InTargetVector: Decodable {
    struct Step: Decodable {
        let name: String
        let kind: PreparedStepKind
        let seconds: Double
        let target: RecordingStepTarget
    }

    struct Sample: Decodable {
        let elapsedSec: Double
        let distanceM: Double
        let powerW: Double?
        let heartRateBpm: Double?
        let speedMps: Double?
    }

    struct ExpectedStep: Decodable {
        let kind: PreparedStepKind
        let actualDurationSec: Int
        let inTargetPct: Double?
    }

    struct Expected: Decodable {
        let durationSec: Int
        let steps: [ExpectedStep]
        let shownPct: Double?
    }

    struct Case: Decodable {
        let name: String
        let steps: [Step]
        let samples: [Sample]
        let expected: Expected
        let encodedBase64: String
    }

    let runId: String
    let device: String
    let startedAt: Int64
    let cases: [Case]
}

private func loadVector() throws -> InTargetVector {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() }
    return try JSONDecoder().decode(
        InTargetVector.self, from: Data(contentsOf: url.appendingPathComponent("packages/contract/vectors/run-in-target.json"))
    )
}

private func record(_ vector: InTargetVector, _ testCase: InTargetVector.Case) throws -> FinishedWatchRun {
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(
            runId: vector.runId, preparedRunId: "prepared-1", family: nil, powerSource: .pod, device: vector.device,
            startedAt: vector.startedAt
        ),
        steps: testCase.steps.map {
            PreparedStep(name: $0.name, kind: $0.kind, end: .time(seconds: $0.seconds), target: PreparedStepTarget($0.target))
        }
    )
    for sample in testCase.samples {
        recorder.record(WatchRunSample(
            elapsedSec: sample.elapsedSec, distanceM: sample.distanceM, powerW: sample.powerW,
            heartRateBpm: sample.heartRateBpm, speedMps: sample.speedMps
        ))
    }
    return try recorder.finish()
}

@Test func theWatchBytesMatchTheInTargetVector() throws {
    let vector = try loadVector()
    for testCase in vector.cases {
        let encoded = try record(vector, testCase).data.base64EncodedString()
        #expect(encoded == testCase.encodedBase64, "\(testCase.name)")
    }
}

@Test func theWatchShowsTheShareOfTheInTargetVector() throws {
    let vector = try loadVector()
    #expect(!vector.cases.isEmpty)
    for testCase in vector.cases {
        let totals = RunTotals.of(try record(vector, testCase).recording)
        #expect(totals.inTargetShare.map { ($0 * 100).rounded() } == testCase.expected.shownPct, "\(testCase.name)")
        #expect(totals.movingSec == Double(testCase.expected.durationSec), "\(testCase.name)")
    }
}

@Test func thePhoneShowsTheShareOfTheInTargetVector() throws {
    for testCase in try loadVector().cases {
        let results = zip(testCase.steps, testCase.expected.steps).enumerated().map { index, pair in
            RunStepResult(
                stepIndex: index, name: pair.0.name, kind: pair.1.kind, startedAtSec: 0, endedAtSec: pair.1.actualDurationSec,
                actualDurationSec: pair.1.actualDurationSec, actualDistanceM: 0, inTargetPct: pair.1.inTargetPct
            )
        }
        let share = RunStepResult.inTargetShare(results)
        #expect(share.map { ($0 * 100).rounded() } == testCase.expected.shownPct, "\(testCase.name)")
    }
}
