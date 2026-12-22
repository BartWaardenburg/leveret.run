import LeveretCore
import Testing

private func days(_ values: [Double?], endingOn end: String = "2026-12-17") -> [RecoverySample] {
    let last = IsoDay.epochDay(end) ?? 0
    return values.enumerated().map { index, value in
        RecoverySample(date: IsoDay.string(epochDay: last - values.count + 1 + index), value: value)
    }
}

@Test func theMedianOfAnOddAndAnEvenListIsTheMiddle() {
    #expect(RecoveryBaseline.median([5, 1, 3]) == 3)
    #expect(RecoveryBaseline.median([4, 1, 3, 2]) == 2.5)
    #expect(RecoveryBaseline.median([]) == nil)
}

@Test func percentilesInterpolateBetweenTheClosestRanks() {
    let values = (1...10).map(Double.init)
    // Type 7: position = p * (n - 1). For p10, position 0.9 lies between 1 and 2.
    #expect(abs((RecoveryBaseline.percentile(values, 10) ?? 0) - 1.9) < 1e-9)
    #expect(abs((RecoveryBaseline.percentile(values, 90) ?? 0) - 9.1) < 1e-9)
    #expect(RecoveryBaseline.percentile(values, 0) == 1)
    #expect(RecoveryBaseline.percentile(values, 100) == 10)
    #expect(RecoveryBaseline.percentile([42], 10) == 42)
}

@Test func aFullWindowGivesTheMedianAndTheTenthToNinetiethBand() {
    let samples = days((1...30).map { Double($0) })
    let context = RecoveryBaseline.context(samples, endingOn: "2026-12-17")
    #expect(context.validDays == 30)
    #expect(context.latest == RecoverySample(date: "2026-12-17", value: 30))
    let band = try? #require(context.band)
    #expect(band?.median == 15.5)
    #expect(abs((band?.low ?? 0) - 3.9) < 1e-9)
    #expect(abs((band?.high ?? 0) - 27.1) < 1e-9)
}

@Test func fewerThanFourteenValidDaysWithholdTheBand() {
    let thirteen = days(Array(repeating: 60, count: 13) + Array(repeating: nil, count: 17))
    let context = RecoveryBaseline.context(thirteen, endingOn: "2026-12-17")
    #expect(context.validDays == 13)
    #expect(context.band == nil)
    #expect(context.latest?.value == 60)

    let fourteen = days(Array(repeating: 60, count: 14))
    #expect(RecoveryBaseline.context(fourteen, endingOn: "2026-12-17").band != nil)
}

@Test func zeroNegativeAndNonFiniteValuesAreNotValidDays() {
    let samples = days([0, -4, .nan, .infinity, 50])
    let context = RecoveryBaseline.context(samples, endingOn: "2026-12-17")
    #expect(context.validDays == 1)
    #expect(context.latest?.value == 50)
}

@Test func daysOutsideTheThirtyDayWindowAreIgnored() {
    let old = days(Array(repeating: 70, count: 20), endingOn: "2026-11-01")
    let recent = days(Array(repeating: 40, count: 10))
    let context = RecoveryBaseline.context(old + recent, endingOn: "2026-12-17")
    #expect(context.validDays == 10)
    #expect(context.band == nil)
    #expect(RecoveryBaseline.context([], endingOn: "not a day").validDays == 0)
}

@Test func everyScreenShowsTheSameRoundedRecoveryRange() {
    let samples = (0..<30).map { RecoverySample(date: IsoDay.string(epochDay: 20_000 + $0), value: 40 + Double($0) * 0.3) }
    let context = RecoveryBaseline.context(samples, endingOn: IsoDay.string(epochDay: 20_029))
    // The last value is 48.7, and the 10th and 90th percentiles are 40.87 and 47.83. All of them round to the nearest number.
    #expect(RecoveryMeasure.restingHeartRate.nowLowHigh(context) == ["49", "41", "48"])
    #expect(RecoveryMeasure.hrv.nowLowHigh(context) == ["49", "41", "48"])
}

@Test func aRecoveryRangeWithoutABandHasNoLimits() {
    let context = RecoveryBaseline.context([RecoverySample(date: "2026-12-20", value: 7.7)], endingOn: "2026-12-20")
    #expect(RecoveryMeasure.sleep.nowLowHigh(context) == ["7h 42m", "-", "-"])
    #expect(RecoveryMeasure.sleep.text(6.999) == "7h 00m")
}
