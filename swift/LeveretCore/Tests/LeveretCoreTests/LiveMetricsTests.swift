import Foundation
import LeveretCore
import Testing

@Test(arguments: [
    (PowerSmoothingWindow.threeSeconds, 290.0),
    (PowerSmoothingWindow.tenSeconds, 245.0),
    (PowerSmoothingWindow.thirtySeconds, 215.0),
])
func theRollingAverageCoversTheSecondsOfItsWindow(window: PowerSmoothingWindow, expected: Double) {
    var average = RollingAverage(window: window)
    var last: Double?
    // 200 W for 25 seconds, then 290 W for 5 seconds.
    for second in 0..<30 {
        last = average.add(second: second, value: second < 25 ? 200 : 290)
    }
    #expect(last == expected)
}

@Test func theWindowLengthsAreThreeTenAndThirtySeconds() {
    #expect(PowerSmoothingWindow.allCases.map(\.seconds) == [3, 10, 30])
}

@Test func aSecondWithoutAReadingDoesNotPullTheAverageDown() {
    var average = RollingAverage(window: .threeSeconds)
    average.add(second: 0, value: 300)
    average.add(second: 1, value: nil)
    #expect(average.add(second: 2, value: .nan) == 300)
    #expect(average.add(second: 3, value: 240) == 240)
    #expect(average.add(second: 6, value: nil) == nil)
}

@Test func theRollingAverageIgnoresASecondThatIsNotLater() {
    var average = RollingAverage(window: .threeSeconds)
    average.add(second: 5, value: 200)
    #expect(average.add(second: 5, value: 400) == 200)
    #expect(average.add(second: 4, value: 400) == 200)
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
    #expect(CalibrationFactor.clamp(1.23456) == 1.2)
    #expect(CalibrationFactor.clamp(0.5) == 0.8)
    #expect(CalibrationFactor.clamp(1.0124) == 1.012)
    #expect(CalibrationFactor.clamp(.nan) == 1)
    #expect(PodDistanceIntegrator(calibration: 2).calibration == 1.2)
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
    (AutoPauseMode.off, RecordingFamily?.some(.easy), 1, false),
    (AutoPauseMode.easyRuns, RecordingFamily?.some(.easy), 1, true),
    (AutoPauseMode.easyRuns, RecordingFamily?.some(.easy), 0, true),
    (AutoPauseMode.easyRuns, RecordingFamily?.some(.easy), 3, false),
    (AutoPauseMode.easyRuns, RecordingFamily?.some(.reps), 1, false),
    (AutoPauseMode.easyRuns, RecordingFamily?.none, 0, false),
    (AutoPauseMode.always, RecordingFamily?.some(.easy), 3, true),
    (AutoPauseMode.always, RecordingFamily?.none, 0, true),
])
func autoPauseAppliesToTheFamiliesAndStructureOfItsMode(
    mode: AutoPauseMode,
    family: RecordingFamily?,
    stepCount: Int,
    expected: Bool
) {
    #expect(mode.applies(to: family, stepCount: stepCount) == expected)
}

@Test func theSplitterClosesEachKilometerAtTheInterpolatedCrossing() throws {
    var splitter = DistanceSplitter()
    // 4 m/s for 250 seconds, then 5 m/s.
    var distance = 0.0
    for second in 0...500 {
        splitter.record(elapsedSec: Double(second), distanceM: distance, powerW: second <= 250 ? 280 : 300)
        distance += second < 250 ? 4 : 5
    }
    #expect(splitter.splits.map(\.number) == [1, 2])
    let first = try #require(splitter.splits.first)
    #expect(abs(first.durationSec - 250) < 1e-9)
    #expect(first.averagePowerW == 280)
    let second = try #require(splitter.lastSplit)
    #expect(abs(second.durationSec - 200) < 1e-9)
    let lapPace = try #require(splitter.lapPaceSecPerKm)
    #expect(abs(lapPace - 200) < 1e-9)
}

@Test func aSplitterForMilesClosesEachMile() {
    var splitter = DistanceSplitter(unit: .mi)
    for second in 0...900 {
        splitter.record(elapsedSec: Double(second), distanceM: Double(second) * 4, powerW: nil)
    }
    #expect(splitter.splits.map(\.number) == [1, 2])
    #expect(splitter.splits.allSatisfy { abs($0.durationSec - 402.336) < 1e-6 })
}

@Test func theLapPaceWaitsForFiftyMeters() {
    var splitter = DistanceSplitter()
    splitter.record(elapsedSec: 0, distanceM: 0, powerW: nil)
    splitter.record(elapsedSec: 10, distanceM: 40, powerW: nil)
    #expect(splitter.lapPaceSecPerKm == nil)
    splitter.record(elapsedSec: 15, distanceM: 60, powerW: nil)
    #expect(splitter.lapPaceSecPerKm == 250)
}

@Test func storedSettingsWithAMissingOrUnknownValueTakeTheStandardValue() throws {
    let json = #"{"powerSmoothing":10,"podCalibration":1.5,"autoPause":"sometimes"}"#
    let settings = try JSONDecoder().decode(WatchRunSettings.self, from: Data(json.utf8))
    #expect(settings.powerSmoothing == .tenSeconds)
    #expect(settings.podCalibration == 1.2)
    #expect(settings.autoPause == WatchRunSettings.standard.autoPause)
    #expect(settings.distanceSource == .pod)
    #expect(!settings.waterLockAtStart)
    #expect(settings.targetAlerts)

    var changed = settings
    changed.podCalibration = 0.95
    let decoded = try JSONDecoder().decode(WatchRunSettings.self, from: JSONEncoder().encode(changed))
    #expect(decoded == changed)
    changed.podCalibration = 3
    #expect(changed.podCalibration == 1.2)
}
