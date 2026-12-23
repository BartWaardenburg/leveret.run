import Foundation
import LeveretCore
import Testing

/// A splitter with one sample per second at `speed` meters per second, up to and including `seconds`.
private func splitter(seconds: Int, speed: Double = 4, unit: DistanceUnitChoice = .km) -> DistanceSplitter {
    var splitter = DistanceSplitter(unit: unit)
    for second in 0...seconds {
        splitter.record(
            elapsedSec: Double(second), distanceM: Double(second) * speed, powerW: 250 + Double(second % 3),
            heartRateBpm: second < 250 ? 140 : 150
        )
    }
    return splitter
}

@Test func eachSplitHoldsTheAverageHeartRateOfItsOwnSamples() {
    let splits = splitter(seconds: 500).splits
    // The sample of the crossing counts for the split that it closes.
    #expect(splits.map { $0.averageHeartRateBpm.map { ($0 * 10).rounded() / 10 } } == [140, 150])
}

@Test func theOpenSplitGivesItsNumberDistanceAndAverages() throws {
    let open = try #require(splitter(seconds: 300).openSplit)
    #expect(open.number == 2)
    #expect(open.distanceM == 200)
    #expect(open.durationSec == 50)
    #expect(open.paceSecPerKm == 250)
    #expect(open.averageHeartRateBpm == 150)
    #expect(DistanceSplitter().openSplit == nil)
    #expect(splitter(seconds: 260).openSplit?.paceSecPerKm == nil)
}

@Test func theSplitterKeepsTheTimesOfTheRaceCheckpointsInEachUnit() {
    for unit in DistanceUnitChoice.allCases {
        let splitter = splitter(seconds: 2600, unit: unit)
        #expect(splitter.checkpointSec == [5000: 1250, 10_000: 2500])
    }
}

@Test func aMarkerBeforeTheMeasuredKilometerClosesTheSplitAtThePress() throws {
    // GPS reads 940 m at the sign of 1 km, half a second after the sample of 235 s.
    var splitter = splitter(seconds: 235)
    splitter.snap(toDistanceM: 1000, afterLastSampleSec: 0.5)
    let first = try #require(splitter.lastSplit)
    #expect(first.number == 1)
    #expect(first.durationSec == 235.5)
    #expect(first.averageHeartRateBpm == 140)
    #expect(splitter.openSplit?.distanceM == 0)
    splitter.record(elapsedSec: 236, distanceM: 1004, powerW: 250)
    splitter.record(elapsedSec: 485, distanceM: 2000, powerW: 250)
    #expect(splitter.lastSplit?.number == 2)
    #expect(splitter.lastSplit?.durationSec == 249.5)
}

@Test func aMarkerAfterTheMeasuredKilometerMovesTheEndOfTheSplitToThePress() throws {
    // GPS closed the kilometer at 250 s. The runner passes the sign at 255 s.
    var splitter = splitter(seconds: 255)
    #expect(splitter.lastSplit?.durationSec == 250)
    splitter.snap(toDistanceM: 1000, afterLastSampleSec: 0)
    #expect(splitter.splits.count == 1)
    #expect(splitter.lastSplit?.durationSec == 255)
    // The six samples after the first end count for the first split again.
    let heartRate = try #require(splitter.lastSplit?.averageHeartRateBpm)
    #expect(abs(heartRate - (250.0 * 140 + 6 * 150) / 256) < 1e-9)
    #expect(splitter.openSplit?.distanceM == 0)
    #expect(splitter.openSplit?.averageHeartRateBpm == nil)
    splitter.record(elapsedSec: 505, distanceM: 2000, powerW: 250)
    #expect(splitter.lastSplit?.durationSec == 250)
}

@Test func aMarkerSetsTheTimeOfItsCheckpoint() {
    var early = splitter(seconds: 1240)
    early.snap(toDistanceM: 5000, afterLastSampleSec: 0)
    #expect(early.checkpointSec == [5000: 1240])
    var late = splitter(seconds: 1260)
    late.snap(toDistanceM: 5000, afterLastSampleSec: 0)
    #expect(late.checkpointSec == [5000: 1260])
}

@Test func aMarkerThatIsNoSplitMovesOnlyTheDistance() {
    // The runner changed the unit of the account between a kill and the resume, so a kilometer marker meets mile splits.
    var splitter = splitter(seconds: 700, unit: .mi)
    splitter.snap(toDistanceM: 2900, afterLastSampleSec: 0)
    #expect(splitter.splits.count == 1)
    splitter.record(elapsedSec: 701, distanceM: 2904, powerW: nil)
    #expect(splitter.openSplit.map { abs($0.distanceM - (2904 - 1609.344)) < 1e-6 } == true)
}

/// The recording holds whole seconds and one row per second, so a review of the recording must give these splits.
@Test func theSplitsAreTheSameAsTheSplitsOfTheRecording() throws {
    var live = DistanceSplitter()
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(runId: "r", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 0), steps: []
    )
    var elapsed = 0.3
    var distance = 0.0
    for tick in 0..<1500 {
        let sample = WatchRunSample(
            elapsedSec: elapsed, distanceM: distance, powerW: 240 + Double(tick % 20), heartRateBpm: 140 + Double(tick % 7)
        )
        recorder.record(sample)
        live.record(elapsedSec: elapsed, distanceM: distance, powerW: sample.powerW, heartRateBpm: sample.heartRateBpm)
        // A pause makes one tick shorter, so two samples can fall in one second.
        elapsed += tick % 400 == 399 ? 0.4 : 1
        distance += 3.7 + Double(tick % 5) * 0.2
    }
    let data = try recorder.finish().data
    let samples = try RecordingCodec.decode(data).samples
    var review = DistanceSplitter()
    for row in samples.elapsedSec.indices {
        review.record(
            elapsedSec: Double(samples.elapsedSec[row]), distanceM: try #require(samples.distanceM[row]),
            powerW: samples.powerW[row], heartRateBpm: samples.heartRateBpm[row]
        )
    }
    let display = WatchDisplay.standard
    func texts(_ splits: [DistanceSplit]) -> [[String]] {
        splits.map { [display.paceText($0.durationSec), display.powerText($0.averagePowerW), WatchNumber.text($0.averageHeartRateBpm)] }
    }
    #expect(live.splits.count == 6)
    #expect(texts(live.splits) == texts(review.splits))
}
