import LeveretCore
import Testing

private let block: [PlanBlockWeek] = (0..<4).map { index in
    PlanBlockWeek(
        weekNumber: index + 1,
        startDate: IsoDay.string(epochDay: (IsoDay.epochDay("2026-12-14") ?? 0) + index * 7),
        phase: .build,
        loadBudget: 400,
        longRunKm: 20
    )
}

@Test func aFullVacationWeekKeepsTheCapacityAndTheNextWeekReturnsInAStep() {
    let vacation = PlanAdaptation(id: "v", kind: .vacation, startDate: "2026-12-21", endDate: "2026-12-27", capacityPct: 30)
    let after = PlanAdaptationModel.apply(vacation, to: block)
    #expect(after[0] == block[0])
    #expect(after[1].loadBudget == 120)
    #expect(after[1].longRunKm == 6)
    #expect(after[2].loadBudget == 340)
    #expect(after[3] == block[3])

    let changes = PlanAdaptationModel.changes(before: block, after: after)
    #expect(changes.map(\.weekNumber) == [2, 3])
    #expect(changes[0].loadDelta == -280)
    #expect(changes[0].longRunDelta == -14)
}

@Test func aPartialWeekScalesByTheOverlappingDays() {
    let illness = PlanAdaptation(id: "i", kind: .illness, startDate: "2026-12-14", endDate: "2026-12-17", capacityPct: 30)
    let after = PlanAdaptationModel.apply(illness, to: block)
    // 4 of 7 days at 30 %: 1 - 4 / 7 * 0.7 = 0.6
    #expect(after[0].loadBudget == 240)
    #expect(after[1].loadBudget == 280)
    #expect(after[2].loadBudget == 360)
}

@Test func aBRaceMarksTheWeekOfTheRace() {
    let race = PlanAdaptation(id: "b", kind: .bRace, startDate: "2026-12-30", endDate: "2026-12-30", capacityPct: 85)
    let after = PlanAdaptationModel.apply(race, to: block)
    #expect(after[2].isBRace)
    #expect(!after[1].isBRace)
}

@Test func anAdaptationOutsideTheBlockOrWithReversedDatesChangesNothing() {
    let later = PlanAdaptation(id: "x", kind: .missedWeek, startDate: "2027-06-01", endDate: "2027-06-07", capacityPct: 0)
    #expect(PlanAdaptationModel.apply(later, to: block) == block)
    let reversed = PlanAdaptation(id: "y", kind: .vacation, startDate: "2026-12-27", endDate: "2026-12-21", capacityPct: 0)
    #expect(PlanAdaptationModel.apply(reversed, to: block) == block)
}

@Test func signedNumbersUseATrueMinusSign() {
    #expect(PlanAdaptationModel.signed(-130) == "\u{2212}130")
    #expect(PlanAdaptationModel.signed(12) == "+12")
    #expect(PlanAdaptationModel.signed(-0.04, digits: 1) == "0.0")
    #expect(PlanAdaptationModel.signed(-4.25, digits: 1) == "\u{2212}4.3")
}

@Test func theShownChangeAgreesWithTheRoundedValuesNextToIt() {
    // 32.349 shows as 32.3 and 63.97 as 64.0. The raw difference of 31.621 shows as 31.6.
    #expect(PlanAdaptationModel.shownChange(from: 32.349, to: 63.97, digits: 1) == "+31.7")
    #expect(PlanAdaptationModel.shownChange(from: 388.4, to: 309.6) == "\u{2212}78")
    #expect(PlanAdaptationModel.shownChange(from: 12.2, to: 11.8) == "0")
}

@Test func aFullCapacityBRaceInTheFinalWeekShowsAsAChange() {
    let race = PlanAdaptation(id: "b", kind: .bRace, startDate: "2027-01-06", endDate: "2027-01-06", capacityPct: 100)
    let after = PlanAdaptationModel.apply(race, to: block)
    #expect(after[3].isBRace)
    #expect(after[3].loadBudget == block[3].loadBudget)
    #expect(after[3].longRunKm == block[3].longRunKm)

    let changes = PlanAdaptationModel.changes(before: block, after: after)
    #expect(changes.map(\.weekNumber) == [4])
    #expect(changes[0].becomesBRace)
    #expect(!changes[0].becomesDeload)
    #expect(changes[0].loadDelta == 0)
}

@Test func aNewDeloadMarkAloneShowsAsAChange() {
    var after = block
    after[1].isDeload = true
    let changes = PlanAdaptationModel.changes(before: block, after: after)
    #expect(changes.map(\.weekNumber) == [2])
    #expect(changes[0].becomesDeload)
    #expect(PlanAdaptationModel.changes(before: after, after: after).isEmpty)
}
