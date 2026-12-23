import LeveretCore
import Testing

@Test func aChangeOfThreeWattsOrMoreGivesAProposal() {
    let proposal = CpConsent.proposal(fittedWatts: 308.4, currentWatts: 305)
    #expect(proposal == CpProposal(fittedWatts: 308, currentWatts: 305))
    #expect(proposal?.deltaWatts == 3)
    #expect(CpConsent.proposal(fittedWatts: 296, currentWatts: 305)?.deltaWatts == -9)
}

@Test(arguments: [(.pod, .watch, false), (.watch, .pod, false), (.pod, .pod, true), (nil, .pod, true), (.pod, nil, true), (nil, nil, true)]
    as [(RecordingPowerSource?, RecordingPowerSource?, Bool)])
func onlyValuesOfOneSourceGiveAProposal(fitted: RecordingPowerSource?, current: RecordingPowerSource?, isProposed: Bool) {
    let proposal = CpConsent.proposal(fittedWatts: 270, fittedSource: fitted, currentWatts: 300, currentSource: current)
    #expect((proposal != nil) == isProposed)
}

@Test func aChangeUnderThreeWattsOrAMissingValueGivesNoProposal() {
    #expect(CpConsent.proposal(fittedWatts: 307, currentWatts: 305) == nil)
    #expect(CpConsent.proposal(fittedWatts: nil, currentWatts: 305) == nil)
    #expect(CpConsent.proposal(fittedWatts: 310, currentWatts: nil) == nil)
    #expect(CpConsent.proposal(fittedWatts: .nan, currentWatts: 305) == nil)
}

@Test func aKeptFitIsNotProposedAgainUntilItMovesThreeWatts() {
    #expect(CpConsent.proposal(fittedWatts: 312, currentWatts: 305, keptFittedWatts: 311) == nil)
    #expect(CpConsent.proposal(fittedWatts: 314, currentWatts: 305, keptFittedWatts: 311) != nil)
}

@Test func theTrimRangeStaysInsideTheRunWithTheMinimumLength() {
    #expect(RunTrim.clamped(RunTrimRange(startSec: -5, endSec: 4000), durationSec: 3600) == RunTrimRange(startSec: 0, endSec: 3600))
    #expect(RunTrim.clamped(RunTrimRange(startSec: 3598, endSec: 3600), durationSec: 3600) == RunTrimRange(startSec: 3590, endSec: 3600))
    #expect(RunTrim.clamped(RunTrimRange(startSec: 0, endSec: 3), durationSec: 3600) == RunTrimRange(startSec: 0, endSec: 10))
}

@Test func theTrimRulesMatchTheServer() {
    #expect(RunTrim.isValid(RunTrimRange(startSec: 60, endSec: 3500), durationSec: 3600))
    #expect(!RunTrim.isValid(RunTrimRange(startSec: 60, endSec: 65), durationSec: 3600))
    #expect(!RunTrim.isValid(RunTrimRange(startSec: 0, endSec: 3601), durationSec: 3600))
    #expect(RunTrim.isFull(RunTrimRange(startSec: 0, endSec: 3600), durationSec: 3600))
    #expect(RunTrimRange(startSec: 60, endSec: 3500).durationSec == 3440)
}

@Test func theEffectiveCpIsTheValueInUseUntilTheRunnerAccepts() {
    // The server value stays in use while a new phone fit waits for consent.
    #expect(CpConsent.effectiveWatts(isManual: false, manualWatts: nil, serverWatts: 286) == 286)
    #expect(CpConsent.effectiveWatts(isManual: false, manualWatts: 300, serverWatts: 286) == 286)
    // Accept stores the fit as the manual value, so the fit is in use after Accept.
    #expect(CpConsent.effectiveWatts(isManual: true, manualWatts: 283, serverWatts: 286) == 283)
    #expect(CpConsent.effectiveWatts(isManual: true, manualWatts: nil, serverWatts: 286) == 286)
    #expect(CpConsent.effectiveWatts(isManual: false, manualWatts: nil, serverWatts: nil) == nil)
    #expect(CpConsent.effectiveWatts(isManual: true, manualWatts: .nan, serverWatts: 0) == nil)
}

@Test func aNewTrimOfATrimmedRunStaysInsideTheCurrentTrim() {
    let window = RunTrimRange(startSec: 60, endSec: 300)
    #expect(RunTrim.clamped(RunTrimRange(startSec: 59, endSec: 300), within: window) == window)
    #expect(RunTrim.clamped(RunTrimRange(startSec: 60, endSec: 301), within: window) == window)
    #expect(RunTrim.clamped(RunTrimRange(startSec: 295, endSec: 300), within: window) == RunTrimRange(startSec: 290, endSec: 300))
    #expect(RunTrim.clamped(RunTrimRange(startSec: 60, endSec: 61), within: window) == RunTrimRange(startSec: 60, endSec: 70))
    #expect(RunTrim.clamped(RunTrimRange(startSec: 100, endSec: 200), within: window) == RunTrimRange(startSec: 100, endSec: 200))
}
