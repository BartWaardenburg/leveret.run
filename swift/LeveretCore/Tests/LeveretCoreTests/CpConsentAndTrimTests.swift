import LeveretCore
import Testing

@Test func aChangeOfThreeWattsOrMoreGivesAProposal() {
    let proposal = CpConsent.proposal(fittedWatts: 308.4, currentWatts: 305)
    #expect(proposal == CpProposal(fittedWatts: 308, currentWatts: 305))
    #expect(proposal?.deltaWatts == 3)
    #expect(CpConsent.proposal(fittedWatts: 296, currentWatts: 305)?.deltaWatts == -9)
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
