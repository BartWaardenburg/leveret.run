import Foundation
import LeveretCore
import Testing

@Test func theUntouchedDefaultLimitIsExactly600Kilometers() {
    for unit in [DistanceUnitChoice.km, .mi] {
        #expect(ShoeLimitEntry(text: ShoeLimitEntry.defaultText(unit: unit), unit: unit) == .limit(km: 600))
    }
    #expect(ShoeLimitEntry.defaultText(unit: .mi) == "373")
    #expect(ShoeLimitEntry(text: "374", unit: .mi) == .limit(km: 601.9))
    #expect(ShoeLimitEntry(text: "650", unit: .km).km == 650)
}

@Test func aLimitOutsideTheRangeIsInvalid() {
    for text in ["10000000000000000000", "1e400", "nan", "inf", "0", "-5", "0.01", "abc", "100001"] {
        #expect(ShoeLimitEntry(text: text, unit: .km) == .invalid)
    }
    #expect(ShoeLimitEntry(text: "10000000000000000000", unit: .mi) == .invalid)
    #expect(ShoeLimitEntry(text: "100000", unit: .km) == .limit(km: 100_000))
    #expect(ShoeLimitEntry(text: " ", unit: .km) == .none && ShoeLimitEntry.none.km == nil)
}

@Test func aManualCriticalPowerOutsideTheRangeIsInvalid() {
    #expect(ManualCpEntry.watts("285") == 285)
    #expect(ManualCpEntry.watts("50") == 50 && ManualCpEntry.watts("1000") == 1000)
    for text in ["", "0", "-1", "49", "1001", "9999", "nan", "inf", "10000", "10000000000000000000"] { #expect(ManualCpEntry.watts(text) == nil) }
}

@Test func aNumberThatIsTooLargeForAnIntegerShowsADash() {
    for value in [1e19, -1e19, 1e300, .infinity, .nan] {
        #expect(RunFormat.fixed(value, digits: 0) == "-")
        #expect(RunFormat.whole(value) == "-")
        #expect(RunFormat.duration(seconds: value) == "-")
        #expect(DistanceUnitChoice.mi.number(km: value, digits: 0) == "-")
        #expect(RecoveryMeasure.sleep.text(value) == "-" && RecoveryMeasure.hrv.text(value) == "-")
        #expect(CpConsent.proposal(fittedWatts: value, currentWatts: 280) == nil)
        #expect(CpConsent.proposal(fittedWatts: 280, currentWatts: value) == nil)
        #expect(ChartLane(values: [value], band: 0...1) == nil)
    }
    #expect(RunFormat.fixed(1e15, digits: 2) == "-")
    #expect(RunFormat.fixed(1234.5, digits: 1) == "1234.5")
    #expect(RunFormat.whole(149.8) == "150" && RunFormat.whole(-0.4) == "0")
}

@Test func aNumberRoundsAsTheWebRoundsIt() {
    // The texts are the answers of `toFixed` for the same values.
    let whole: [(Double, String)] = [(264.8, "265"), (264.5, "265"), (264.4, "264"), (0.5, "1"), (2.5, "3"), (-2.5, "-3"), (1000.7, "1001")]
    for (value, text) in whole { #expect(RunFormat.whole(value) == text) }
    let decimals: [(Double, Int, String)] = [
        (0.25, 1, "0.3"), (1.45, 1, "1.4"), (0.15, 1, "0.1"), (0.35, 1, "0.3"), (1.005, 2, "1.00"), (8.345, 2, "8.35"),
    ]
    for (value, digits, text) in decimals { #expect(RunFormat.fixed(value, digits: digits) == text) }
}
