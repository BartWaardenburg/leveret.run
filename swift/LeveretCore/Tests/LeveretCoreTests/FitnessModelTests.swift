import LeveretCore
import Testing

@Test func oneRunAndEightRestDaysDecayToTheModelValues() {
    // `packages/models/src/Fitness.ts` gives fatigue 4.24 and form -2.30 for this case.
    let series = FitnessModel.series(loads: [("2027-01-01", 100)], through: "2027-01-09")
    #expect(series.count == 9)
    #expect(series.last?.date == "2027-01-09")
    #expect(series.last?.load == 0)
    #expect(series.last.map { Int($0.fatigue.rounded()) } == 4)
    #expect(series.last.map { Int($0.form.rounded()) } == -2)
}

@Test func anApiSeriesExtendsWithRestDaysThroughToday() {
    let point = FitnessModel.Day(date: "2027-01-01", load: 100, fitness: 2.353, fatigue: 13.31, form: -10.957)
    let series = FitnessModel.extended([point], through: "2027-01-09")
    #expect(series.count == 9)
    #expect(series.dropFirst().allSatisfy { $0.load == 0 })
    #expect(series.last.map { Int($0.fatigue.rounded()) } == 4)
    #expect(series.last.map { Int($0.form.rounded()) } == -2)
}

@Test func aSeriesThatReachesTodayStaysAsItIs() {
    let point = FitnessModel.Day(date: "2027-01-09", load: 50, fitness: 40, fatigue: 45, form: -5)
    #expect(FitnessModel.extended([point], through: "2027-01-09") == [point])
    #expect(FitnessModel.extended([point], through: "2027-01-08") == [point])
    #expect(FitnessModel.extended([], through: "2027-01-09").isEmpty)
}

@Test func theSixWeekChangeNeedsSixWeeksOfHistory() {
    let short = FitnessModel.series(loads: [("2027-01-01", 100)], through: "2027-02-11")
    #expect(short.count == 42)
    #expect(FitnessModel.fitnessChange(short, overDays: 42) == nil)

    let long = FitnessModel.series(loads: [("2027-01-01", 100)], through: "2027-02-12")
    #expect(long.count == 43)
    let change = FitnessModel.fitnessChange(long, overDays: 42)
    #expect(change.map { $0 < 0 } == true)
    #expect(change == long[42].fitness - long[0].fitness)
}
