import Foundation
import LeveretCore
import Testing

@Test func onlyTheOtherKnownSourceIsOffTheScale() {
    #expect(RunPowerSource.allCases.filter { $0.isOnScale(of: .pod) } == [.pod, .unknown])
    #expect(RunPowerSource.allCases.filter { $0.isOnScale(of: .watch) } == [.watch, .unknown])
    #expect(RunPowerSource.allCases.allSatisfy { $0.isOnScale(of: nil) })
}

@Test func aNewSourceOrBasisOfTheServerDoesNotBlockTheDocument() throws {
    let sources = try JSONDecoder().decode([RunPowerSource].self, from: Data(#"["pod","treadmill"]"#.utf8))
    #expect(sources == [.pod, .unknown])
    let bases = try JSONDecoder().decode([RunLoadBasis].self, from: Data(#"["other-source","heart-rate"]"#.utf8))
    #expect(bases == [.otherSource, .other])
}

@Test func aSumWithAnEstimateIsAnEstimate() {
    let days = LoadValue.byDay([("2026-12-14", 40), ("2026-12-15", 52.4)], estimatedDays: ["2026-12-15"])
    #expect(days["2026-12-14"] == LoadValue(40) && days["2026-12-15"]?.text == "~52" && days["2026-12-15"]?.spoken == "estimated 52")
    let total = PlanWeek.total([days["2026-12-14"], days["2026-12-15"]])
    #expect(total?.text == "~92")
    #expect(PlanWeek.total([days["2026-12-14"], 10])?.text == "50")
    #expect(PlanWeek.total([days["2026-12-15"], nil]) == nil)
}

@Test func theWeekAndTheDaysKeepTheMarkOfAnEstimate() {
    let loads: [String: LoadValue] = ["2026-12-14": 40, "2026-12-15": LoadValue(52, isEstimate: true)]
    let days = PlanWeek.days(["2026-12-14", "2026-12-15"], scheduled: [], recorded: [], loads: loads)
    #expect(PlanWeek.summary(days, loadBudget: 100).doneLoad == LoadValue(92, isEstimate: true))
    let volume = PlanWeek.dailyVolume(loads.map { DayVolume(date: $0.key, km: 0, load: $0.value) }, endingOn: "2026-12-15", count: 2)
    #expect(volume.map { $0.load?.isEstimate } == [false, true])
}

// MARK: Power targets on the watch

private let intervals = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 600), target: .none),
    PreparedStep(name: "Threshold", kind: .work, end: .distance(meters: 1000), target: .power(minWatts: 285, maxWatts: 300)),
    PreparedStep(name: "Pace", kind: .work, end: .button, target: .pace(minSecondsPerKilometer: 240, maxSecondsPerKilometer: 250)),
    PreparedStep(name: "Easy", kind: .coolDown, end: .time(seconds: 300), target: .heartRate(minBeatsPerMinute: 120, maxBeatsPerMinute: 140)),
]

@Test func aRunOnTheOtherSourceLosesOnlyItsPowerTargets() {
    let check = PowerTargetCheck(steps: intervals, recording: .watch, criticalPowerSource: .pod)
    #expect(check.steps.map(\.target) == [.none, .none, intervals[2].target, intervals[3].target])
    #expect(check.steps.map(\.end) == intervals.map(\.end) && check.steps.map(\.name) == intervals.map(\.name))
    #expect(check.warning == "Power targets off: pod CP")
    #expect(PowerTargetCheck(steps: intervals, recording: .pod, criticalPowerSource: .watch).warning == "Power targets off: watch CP")
}

@Test(arguments: [(RecordingPowerSource.pod, RecordingPowerSource?.some(.pod)), (.watch, .watch), (.pod, nil), (.watch, nil)])
func theSameOrAnUnknownSourceKeepsTheTargets(recording: RecordingPowerSource, criticalPower: RecordingPowerSource?) {
    let check = PowerTargetCheck(steps: intervals, recording: recording, criticalPowerSource: criticalPower)
    #expect(check.steps == intervals && check.warning == nil)
}

@Test func aPlanWithoutAPowerTargetHasNoWarning() {
    let check = PowerTargetCheck(steps: [intervals[0], intervals[2]], recording: .watch, criticalPowerSource: .pod)
    #expect(check.steps == [intervals[0], intervals[2]] && check.warning == nil)
}

@Test(arguments: [RecordingPowerSource.pod, .watch])
func aRunWithoutACriticalPowerSaysSo(recording: RecordingPowerSource) {
    let steps = [PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 60), target: .none), intervals[2]]
    let check = PowerTargetCheck(steps: steps, recording: recording, criticalPowerSource: nil, serverDroppedTargets: true)
    #expect(check.steps == steps)
    #expect(check.warning == "Power targets off: no CP")
}

@Test func theRecordingOfARunOnTheOtherSourceHasNoPowerTargetAndItsStepsGoOn() throws {
    let steps = [
        PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 5), target: .power(minWatts: 285, maxWatts: 300)),
        PreparedStep(name: "Out", kind: .coolDown, end: .button, target: .none),
    ]
    let identity = WatchRunIdentity(runId: "r", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 0)
    var recorder = WatchRunRecorder(
        identity: identity, steps: PowerTargetCheck(steps: steps, recording: .watch, criticalPowerSource: .pod).steps
    )
    for second in 0..<10 {
        recorder.record(WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 3, powerW: 400))
        #expect(recorder.state.zoneStatus == .none)
    }
    let run = try recorder.finish()
    #expect(run.recording.header.stepEvents.map(\.target) == [.none, .none])
    #expect(run.recording.header.stepEvents.map(\.endedAtSec) == [5, 10])
    #expect(run.recording.samples.powerW.allSatisfy { $0 == 400 })
}

// MARK: The critical power in use

@Test func theCriticalPowerInUseHasTheSourceOfItsOwnValue() {
    func inUse(_ isManual: Bool, _ manual: Double?, _ server: Double?) -> CriticalPowerInUse? {
        CpConsent.inUse(isManual: isManual, manualWatts: manual, manualSource: .watch, serverWatts: server, serverSource: .pod)
    }
    #expect(inUse(true, 290, 280) == CriticalPowerInUse(watts: 290, source: .watch))
    #expect(inUse(false, 290, 280) == CriticalPowerInUse(watts: 280, source: .pod))
    #expect(inUse(true, nil, 280) == CriticalPowerInUse(watts: 280, source: .pod))
    #expect(inUse(false, 290, nil) == nil)
}

@Test func aSourceIsNamedOnlyWhenItIsNotTheReference() {
    #expect(RunPowerSource.allCases.map { $0.title(unless: .pod) } == [nil, "Watch", "Unknown"])
    #expect(RunPowerSource.allCases.map { $0.title(unless: nil) } == ["Pod", "Watch", nil])
}
