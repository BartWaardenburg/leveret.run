import LeveretCore
import Testing

private func account(_ seq: Int, unit: DistanceUnitChoice, power: String, cp: Double? = 280) -> WatchAccountSettings {
    WatchAccountSettings(changeSeq: seq, distanceUnit: unit, powerDisplay: power, powerSmoothingSec: 3, autoPauseEasy: false, cpWatts: cp)
}

private func document(_ seq: Int?, unit: DistanceUnitChoice?, power: String?, source: RecordingPowerSource? = .pod) -> WatchDocumentValues {
    WatchDocumentValues(displaySeq: seq, distanceUnit: unit, powerDisplay: power, cpWatts: 300, cpSource: source)
}

@Test func theNewestSettingsWin() {
    let miles = document(8, unit: .mi, power: "percent_cp")
    let old = account(7, unit: .km, power: "watts")
    #expect(WatchDisplay(document: miles, account: old, recording: .pod) == WatchDisplay(unit: .mi, cpWatts: 300))
    let new = account(9, unit: .km, power: "watts")
    #expect(WatchDisplay(document: miles, account: new, recording: .pod) == .standard)
}

@Test func aWatchWithoutSettingsShowsKilometersAndWatts() {
    #expect(WatchDisplay(document: nil, account: nil, recording: .pod) == .standard)
    #expect(WatchDisplay(document: document(nil, unit: nil, power: nil), account: nil, recording: .pod) == .standard)
}

@Test func anOlderServerLeavesTheSettingsToThePhone() {
    let display = WatchDisplay(
        document: document(nil, unit: nil, power: nil), account: account(1, unit: .mi, power: "percent_cp"), recording: .pod
    )
    #expect(display == WatchDisplay(unit: .mi, cpWatts: 300))
}

@Test func aRunOnTheOtherSourceThanTheCriticalPowerShowsWatts() {
    let values = document(1, unit: .km, power: "percent_cp")
    #expect(WatchDisplay(document: values, account: nil, recording: .watch).powerUnit == "W")
    #expect(WatchDisplay(document: values, account: nil, recording: .pod).powerUnit == "% CP")
    let unknown = document(1, unit: .km, power: "percent_cp", source: nil)
    #expect(WatchDisplay(document: unknown, account: nil, recording: .watch).powerUnit == "% CP")
}

@Test func aPercentageNeedsACriticalPower() {
    let values = WatchDocumentValues(displaySeq: 1, distanceUnit: .km, powerDisplay: "percent_cp")
    #expect(WatchDisplay(document: values, account: nil, recording: .pod).cpWatts == nil)
    #expect(WatchDisplay(unit: .km, cpWatts: 0).power(250) == 250)
    #expect(WatchDisplay(unit: .km, cpWatts: 300).power(285) == 95)
    #expect(WatchDisplay(unit: .km, cpWatts: 300).power(nil) == nil)
}

@Test func theTextsFollowTheUnits() {
    let metric = WatchDisplay.standard
    let miles = WatchDisplay(unit: .mi, cpWatts: 300)
    #expect(metric.distanceText(8046.72) == "8.05" && miles.distanceText(8046.72) == "5.00")
    #expect(metric.paceText(240) == "4:00" && miles.paceText(240) == "6:26")
    #expect(miles.paceText(speed: 0.4) == "--:--" && miles.paceText(nil) == "--:--")
    #expect(metric.powerText(285) == "285" && miles.powerText(285) == "95" && miles.powerText(nil) == "--")
    #expect(metric.stepDistance(3000) == ("3000", "m") && miles.stepDistance(800) == ("800", "m"))
    #expect(miles.stepDistance(3218.688) == ("2.00", "mi"))
}

@Test func eachTargetShowsInItsOwnUnit() {
    let miles = WatchDisplay(unit: .mi, cpWatts: 300)
    let power = PreparedStepTarget.power(minWatts: 285, maxWatts: 300)
    #expect(WatchDisplay.standard.targetText(power) == "285\u{2013}300 W")
    #expect(miles.targetText(power) == "95\u{2013}100 % CP")
    #expect(miles.targetText(.heartRate(minBeatsPerMinute: 140, maxBeatsPerMinute: 150)) == "140\u{2013}150 bpm")
    #expect(miles.targetText(.pace(minSecondsPerKilometer: 240, maxSecondsPerKilometer: 260)) == "6:26\u{2013}6:58 /mi")
    #expect(miles.targetText(.none) == nil)
}

@Test func theGoalOfTheAccountIsTheGoalUntilTheRunnerSetsAnother() {
    var choice = RaceGoalChoice()
    #expect(choice.goalSec == nil)
    choice.receive(accountSec: 5880)
    #expect(choice.goalSec == 5880)
    choice.choose(6000)
    // The same goal comes with each refresh.
    choice.receive(accountSec: 5880)
    #expect(choice.goalSec == 6000)
    choice.receive(accountSec: 5700)
    #expect(choice.goalSec == 5700)
}

@Test func aGoalSetOnTheWatchStaysWithoutAGoalOfTheAccount() {
    var choice = RaceGoalChoice(chosenSec: 6600)
    choice.receive(accountSec: nil)
    #expect(choice.goalSec == 6600)
    choice.receive(accountSec: 5880)
    choice.receive(accountSec: nil)
    #expect(choice.goalSec == nil)
}

@Test func aRefreshStartsAtMostEachThirtySecondsAndNeverDuringARun() {
    var gate = RefreshGate()
    var opened: [Double] = []
    for time in [0.0, 10, 29.9, 30, 45, 61] where gate.opens(at: time, runOnScreen: false) { opened.append(time) }
    #expect(opened == [0, 30, 61])
    let duringRun = gate.opens(at: 200, runOnScreen: true)
    let afterRun = gate.opens(at: 201, runOnScreen: false)
    #expect(!duringRun && afterRun)
}

@Test(arguments: [(162.0, 197.0, false), (187, 223, false), (198, 242, false), (208, 248, false), (205, 251, true), (211, 257, true)])
func onlyAnUltraHasAnActionButton(width: Double, height: Double, expected: Bool) {
    #expect(WatchHardware.hasActionButton(screenWidth: width, screenHeight: height) == expected)
}
