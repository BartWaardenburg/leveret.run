import Foundation
import LeveretCore
import Testing

@Test(arguments: [
    (PowerSmoothingWindow.threeSeconds, 290.0),
    (PowerSmoothingWindow.tenSeconds, 245.0),
    (PowerSmoothingWindow.thirtySeconds, 215.0),
])
func theRollingAverageCoversTheSecondsOfItsWindow(window: PowerSmoothingWindow, expected: Double) {
    var average = RollingPowerAverage(window: window)
    var last: Double?
    // 200 W for 25 seconds, then 290 W for 5 seconds.
    for second in 0..<30 {
        last = average.add(second: second, watts: second < 25 ? 200 : 290)
    }
    #expect(last == expected)
}

@Test func theWindowLengthsAreThreeTenAndThirtySeconds() {
    #expect(PowerSmoothingWindow.allCases.map(\.seconds) == [3, 10, 30])
}

@Test func aSecondWithoutAReadingDoesNotPullTheAverageDown() {
    var average = RollingPowerAverage(window: .threeSeconds)
    average.add(second: 0, watts: 300)
    average.add(second: 1, watts: nil)
    #expect(average.add(second: 2, watts: .nan) == 300)
    #expect(average.add(second: 3, watts: 240) == 240)
    #expect(average.add(second: 6, watts: nil) == nil)
}

@Test func theRollingAverageIgnoresASecondThatIsNotLater() {
    var average = RollingPowerAverage(window: .threeSeconds)
    average.add(second: 5, watts: 200)
    #expect(average.add(second: 5, watts: 400) == 200)
    #expect(average.add(second: 4, watts: 400) == 200)
}

@Test func thePodDistanceUsesTheCalibrationAndSkipsALongDrop() {
    var distance = PodDistanceIntegrator(calibration: 1.02)
    distance.add(elapsedSec: 0, speedMps: 4)
    distance.add(elapsedSec: 1, speedMps: 4)
    distance.add(elapsedSec: 2, speedMps: nil)
    #expect(abs(distance.meters - 4.08) < 1e-9)
    // 10 seconds without a sample add nothing.
    distance.add(elapsedSec: 12, speedMps: 4)
    #expect(abs(distance.meters - 4.08) < 1e-9)
    distance.add(elapsedSec: 13, speedMps: 5)
    #expect(abs(distance.meters - 9.18) < 1e-9)
}

@Test func thePodCalibrationStaysInItsRange() {
    #expect(PodCalibration.clamp(1.23456) == 1.1)
    #expect(PodCalibration.clamp(0.5) == 0.9)
    #expect(PodCalibration.clamp(1.0124) == 1.012)
    #expect(PodCalibration.clamp(.nan) == 1)
    #expect(PodDistanceIntegrator(calibration: 2).calibration == 1.1)
}

@Test func autoPausePausesAfterFourSlowSecondsAndResumesAfterTwoFastSeconds() {
    var detector = AutoPauseDetector()
    var changes: [AutoPauseChange?] = []
    let speeds: [Double?] = [3, 0.5, 0.4, nil, 0.3, 0.2, 0.1, 2, 2, 2.5]
    for (second, speed) in speeds.enumerated() {
        changes.append(detector.update(speedMps: speed, at: Double(second)))
    }
    #expect(changes == [nil, nil, nil, nil, nil, .paused, nil, nil, nil, .resumed])
    #expect(!detector.isPaused)
}

@Test func aFastSecondResetsTheStopCount() {
    var detector = AutoPauseDetector()
    let speeds: [Double] = [0.5, 0.5, 0.5, 3, 0.5, 0.5, 0.5]
    let changes = speeds.enumerated().map { detector.update(speedMps: $1, at: Double($0)) }
    #expect(changes.allSatisfy { $0 == nil })
    #expect(!detector.isPaused)
}

@Test(arguments: [
    (AutoPauseMode.off, RecordingFamily?.some(.easy), false),
    (AutoPauseMode.easyRuns, RecordingFamily?.some(.easy), true),
    (AutoPauseMode.easyRuns, RecordingFamily?.some(.reps), false),
    (AutoPauseMode.easyRuns, RecordingFamily?.none, false),
    (AutoPauseMode.always, RecordingFamily?.none, true),
])
func autoPauseAppliesToTheFamiliesOfItsMode(mode: AutoPauseMode, family: RecordingFamily?, expected: Bool) {
    #expect(mode.applies(to: family) == expected)
}

@Test func theSplitterClosesEachKilometerAtTheInterpolatedCrossing() throws {
    var splitter = KilometerSplitter()
    // 4 m/s for 250 seconds, then 5 m/s.
    var distance = 0.0
    for second in 0...500 {
        splitter.record(elapsedSec: Double(second), distanceM: distance, powerW: second <= 250 ? 280 : 300)
        distance += second < 250 ? 4 : 5
    }
    #expect(splitter.splits.map(\.kilometer) == [1, 2])
    let first = try #require(splitter.splits.first)
    #expect(abs(first.durationSec - 250) < 1e-9)
    #expect(first.averagePowerW == 280)
    let second = try #require(splitter.lastSplit)
    #expect(abs(second.durationSec - 200) < 1e-9)
    let lapPace = try #require(splitter.lapPaceSecPerKm)
    #expect(abs(lapPace - 200) < 1e-9)
}

@Test func theLapPaceWaitsForFiftyMeters() {
    var splitter = KilometerSplitter()
    splitter.record(elapsedSec: 0, distanceM: 0, powerW: nil)
    splitter.record(elapsedSec: 10, distanceM: 40, powerW: nil)
    #expect(splitter.lapPaceSecPerKm == nil)
    splitter.record(elapsedSec: 15, distanceM: 60, powerW: nil)
    #expect(splitter.lapPaceSecPerKm == 250)
}

@Test func aSplitterAfterAnInterruptionStartsAtTheLastSample() throws {
    var splitter = KilometerSplitter(elapsedSec: 1200, distanceM: 4800)
    splitter.record(elapsedSec: 1201, distanceM: 4804, powerW: 250)
    #expect(splitter.splits.isEmpty)
    #expect(splitter.lapPaceSecPerKm == nil)
    splitter.record(elapsedSec: 1260, distanceM: 5040, powerW: 250)
    let split = try #require(splitter.lastSplit)
    #expect(split.kilometer == 5)
    #expect(abs(split.durationSec - 50) < 1e-9)
    splitter.record(elapsedSec: 1265, distanceM: 5060, powerW: 250)
    let lapPace = try #require(splitter.lapPaceSecPerKm)
    #expect(abs(lapPace - 250) < 1e-9)
}

@Test func storedSettingsWithAMissingOrUnknownValueTakeTheStandardValue() throws {
    let json = #"{"powerSmoothing":10,"podCalibration":1.5,"autoPause":"sometimes"}"#
    let settings = try JSONDecoder().decode(WatchRunSettings.self, from: Data(json.utf8))
    #expect(settings.powerSmoothing == .tenSeconds)
    #expect(settings.podCalibration == 1.1)
    #expect(settings.autoPause == WatchRunSettings.standard.autoPause)
    #expect(settings.distanceSource == .pod)
    #expect(settings.waterLockAtStart)

    var changed = settings
    changed.podCalibration = 0.95
    let decoded = try JSONDecoder().decode(WatchRunSettings.self, from: JSONEncoder().encode(changed))
    #expect(decoded == changed)
    changed.podCalibration = 3
    #expect(changed.podCalibration == 1.1)
}
