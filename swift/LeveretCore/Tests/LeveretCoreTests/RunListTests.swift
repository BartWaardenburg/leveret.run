import LeveretCore
import Testing

// MARK: Load level

@Test func theLoadLevelRisesAtItsFloors() {
    #expect([0, 44.9, 45, 59.9, 60, 99.9, 100, 250].map { LoadLevel(load: $0)?.rawValue } == [1, 1, 2, 2, 3, 3, 4, 4])
}

@Test func aMissingOrBadLoadHasNoLevel() {
    #expect(LoadLevel(load: nil) == nil)
    #expect(LoadLevel(load: -1) == nil)
    #expect(LoadLevel(load: .nan) == nil)
    #expect(LoadLevel(load: .infinity) == nil)
}

@Test func anEstimatedLoadKeepsItsMarkAndHasTheSameLevel() {
    let estimate = LoadValue(86, isEstimate: true)
    #expect(estimate.text == "~86")
    #expect(estimate.level == .three)
    #expect(LoadValue(86).level == .three)
}

// MARK: Result of a run

private func entry(
    _ id: String, startedAt: Int64 = 0, isTest: Bool = false, isOnActiveScale: Bool = true, _ powers: [Int: Double] = [:]
) -> RunResultInput {
    RunResultInput(
        id: id, startedAt: startedAt, isTest: isTest, isOnActiveScale: isOnActiveScale,
        bestPowers: powers.sorted { $0.key < $1.key }.map { PowerCurvePoint(durationSec: $0.key, watts: $0.value) }
    )
}

@Test func aTestRunShowsItsCriticalPowerBeforeItsBests() {
    let results = RunResult.byRun([entry("test", isTest: true, [300: 340])], cpWatts: ["test": 304.6])
    #expect(results["test"] == .criticalPower(watts: 304.6))
    #expect(results["test"]?.text == "305 W CP")
}

@Test func onlyATestRunShowsACriticalPower() {
    let results = RunResult.byRun([entry("easy", [300: 312])], cpWatts: ["easy": 305])
    #expect(results["easy"]?.text == "312 W 5 min PR")
}

@Test func aTestRunWithoutACriticalPowerShowsItsBest() {
    #expect(RunResult.byRun([entry("test", isTest: true, [180: 350])], cpWatts: [:])["test"]?.text == "350 W 3 min PR")
}

@Test func aRunShowsTheLongestDurationWhereItHoldsTheBest() {
    let results = RunResult.byRun(
        [entry("a", [60: 420, 300: 312, 720: 290]), entry("b", [60: 400, 300: 300, 720: 295]), entry("c", [60: 390])], cpWatts: [:]
    )
    #expect(results["a"]?.text == "312 W 5 min PR")
    #expect(results["b"]?.text == "295 W 12 min PR")
    #expect(results["c"] == nil)
}

@Test func theEarlierRunKeepsATie() {
    let results = RunResult.byRun([entry("new", startedAt: 2, [300: 312]), entry("old", startedAt: 1, [300: 312])], cpWatts: [:])
    #expect(results["old"] != nil && results["new"] == nil)
}

@Test func aRunOfTheOtherPowerSourceHoldsNoBest() {
    let results = RunResult.byRun([entry("watch", isOnActiveScale: false, [300: 400]), entry("pod", [300: 312])], cpWatts: [:])
    #expect(results["watch"] == nil)
    #expect(results["pod"]?.text == "312 W 5 min PR")
}

@Test func aDurationJustPastAStandardOneCountsForIt() {
    // 330 s is within 10% of 5 min and 331 s is not. An exact point wins over a longer one.
    #expect(RunResult.byRun([entry("a", [330: 310])], cpWatts: [:])["a"]?.text == "310 W 5 min PR")
    #expect(RunResult.byRun([entry("a", [331: 310])], cpWatts: [:])["a"] == nil)
    #expect(RunResult.byRun([entry("a", [300: 312, 310: 311])], cpWatts: [:])["a"]?.text == "312 W 5 min PR")
    #expect(RunResult.byRun([entry("a", [300: 0, 310: 311])], cpWatts: [:])["a"]?.text == "311 W 5 min PR")
}

// MARK: Week header

@Test func everyWeekHasANameItsDaysAndItsTotals() {
    let today = IsoDay.epochDay("2026-12-30") ?? 0
    let monday = WeekLabel.weekStart(epochDay: today)
    let headers = [0, 7, 14].map {
        WeekHeaderText(weekStart: monday - $0, today: today, meters: 38_100, seconds: 12_120, runs: 4, unit: .km)
    }
    #expect(headers.map(\.name) == ["This week", "Last week", "Week 51"])
    #expect(headers.map(\.range) == ["28 Dec to 3 Jan", "21 to 27 Dec", "14 to 20 Dec"])
    #expect(headers.allSatisfy { $0.totals == "38.1 km, 4 runs, 3h 22m" })
}

@Test func theTotalsOfAWeekFollowTheUnitAndTheCount() {
    let header = WeekHeaderText(weekStart: 0, today: 0, meters: 8046.72, seconds: 2700, runs: 1, unit: .mi)
    #expect(header.totals == "5.0 mi, 1 run, 45m")
}

// MARK: Signature

@Test func aSignatureKeepsItsShapeWithFewerBars() {
    #expect(SignatureBars.resampled([1, 3, 5, 7], count: 2) == [2, 6])
    #expect(SignatureBars.resampled([1, nil, nil, nil], count: 2) == [1, nil])
    #expect(SignatureBars.resampled([1, 2], count: 4) == [1, 2])
    #expect(SignatureBars.resampled([], count: 4) == [])
    let bars = SignatureBars.resampled((0..<64).map { Double($0) }, count: 40)
    #expect(bars.count == 40 && bars.allSatisfy { $0 != nil })
}
