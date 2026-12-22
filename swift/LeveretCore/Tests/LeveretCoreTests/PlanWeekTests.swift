import LeveretCore
import Testing

@Test func isoDaysRoundTripAcrossLeapYearsAndEras() {
    for text in ["1970-01-01", "2000-02-29", "2024-12-31", "2026-12-17", "1969-12-31", "2100-03-01"] {
        let day = IsoDay.epochDay(text)
        #expect(day.map { IsoDay.string(epochDay: $0) } == text)
    }
    #expect(IsoDay.epochDay("1970-01-01") == 0)
    #expect(IsoDay.epochDay("1969-12-31") == -1)
    #expect(IsoDay.epochDay("2026-02-29") == nil)
    #expect(IsoDay.epochDay("2026-13-01") == nil)
    #expect(IsoDay.epochDay("26-12-17") == nil)
    #expect(IsoDay.adding(1, to: "2026-12-31") == "2027-01-01")
}

@Test func theWeekRunsFromMondayToSunday() {
    // 2026-12-17 is a Thursday.
    let dates = PlanWeek.dates(weekContaining: "2026-12-17")
    #expect(dates.first == "2026-12-14")
    #expect(dates.last == "2026-12-20")
    #expect(dates.count == 7)
    #expect(PlanWeek.dates(weekContaining: "2026-12-14").first == "2026-12-14")
    #expect(PlanWeek.dates(weekContaining: "2026-12-20").first == "2026-12-14")
    #expect(PlanWeek.dates(weekContaining: "not a date").isEmpty)
}

@Test func theDayStatusFollowsTheDateAndTheRuns() {
    let today = "2026-12-17"
    #expect(PlanWeek.status(of: PlanDay(date: "2026-12-15", title: "Reps", doneKm: 9.2), today: today) == .done)
    #expect(PlanWeek.status(of: PlanDay(date: "2026-12-15", title: "Reps"), today: today) == .missed)
    #expect(PlanWeek.status(of: PlanDay(date: today, title: "Easy"), today: today) == .today)
    #expect(PlanWeek.status(of: PlanDay(date: "2026-12-19", title: "Long"), today: today) == .planned)
    #expect(PlanWeek.status(of: PlanDay(date: "2026-12-19", title: "Long", skipped: true), today: today) == .skipped)
    #expect(PlanWeek.status(of: PlanDay(date: "2026-12-18"), today: today) == .rest)
    // A run on a rest day still counts as done.
    #expect(PlanWeek.status(of: PlanDay(date: "2026-12-16", doneKm: 5), today: today) == .done)
}

@Test func theSummaryLeavesSkippedDaysOutOfThePlan() {
    let days = [
        PlanDay(date: "2026-12-14", title: "Easy", plannedKm: 8, plannedLoad: 40, doneKm: 8.3, doneLoad: 42),
        PlanDay(date: "2026-12-16", title: "Reps", plannedKm: 12, plannedLoad: 90, doneKm: 12.1, doneLoad: 95),
        PlanDay(date: "2026-12-18", title: "Steady", plannedKm: 10, plannedLoad: 70, skipped: true),
        PlanDay(date: "2026-12-20", title: "Long", plannedKm: 24, plannedLoad: 150),
    ]
    let summary = PlanWeek.summary(days, loadBudget: 300)
    #expect(summary.plannedKm == 44)
    #expect(abs(summary.doneKm - 20.4) < 1e-9)
    #expect(summary.plannedLoad == 280)
    #expect(summary.doneLoad == 137)
    #expect(abs(summary.kmProgress - 20.4 / 44) < 1e-12)
    #expect(abs(summary.loadProgress - 137.0 / 280) < 1e-12)
    #expect(!summary.isOverBudget)
    #expect(PlanWeek.summary(days, loadBudget: 100).isOverBudget)
    #expect(PlanWeek.summary(days, loadBudget: 100).loadProgress == summary.loadProgress)
    #expect(PlanWeek.summary([], loadBudget: 0).kmProgress == 0)
}

@Test func aMoveSwapsTheWorkoutsAndKeepsTheRuns() {
    let days = [
        PlanDay(date: "2026-12-17", title: "Reps", family: .reps, plannedKm: 12, plannedLoad: 90),
        PlanDay(date: "2026-12-18", doneKm: 3),
    ]
    let moved = PlanWeek.move(days, from: "2026-12-17", to: "2026-12-18")
    #expect(moved[0].date == "2026-12-17")
    #expect(moved[0].title == nil)
    #expect(moved[0].plannedKm == 0)
    #expect(moved[1].date == "2026-12-18")
    #expect(moved[1].title == "Reps")
    #expect(moved[1].family == .reps)
    #expect(moved[1].plannedLoad == 90)
    #expect(moved[1].doneKm == 3)
    #expect(PlanWeek.move(days, from: "2026-12-17", to: "2027-01-01") == days)
}

@Test func skipSetsAndClearsTheMark() {
    let days = [PlanDay(date: "2026-12-17", title: "Reps")]
    let skipped = PlanWeek.setSkipped(true, date: "2026-12-17", in: days)
    #expect(skipped[0].skipped)
    #expect(!PlanWeek.setSkipped(false, date: "2026-12-17", in: skipped)[0].skipped)
}

@Test func theDailyVolumeAddsRunsOfOneDayAndFillsEmptyDays() {
    let entries = [
        DayVolume(date: "2026-12-11", km: 30, load: 200),
        DayVolume(date: "2026-12-12", km: 8, load: 40),
        DayVolume(date: "2026-12-15", km: 5, load: 20),
        DayVolume(date: "2026-12-15", km: 6, load: 30),
        DayVolume(date: "2026-12-17", km: 10, load: 60),
    ]
    let week = PlanWeek.dailyVolume(entries, endingOn: "2026-12-17")
    #expect(week.map(\.date) == [
        "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17",
    ])
    #expect(week.map(\.km) == [30, 8, 0, 0, 11, 0, 10])
    #expect(week.map(\.load) == [200, 40, 0, 0, 50, 0, 60])
    #expect(PlanWeek.dailyVolume(entries, endingOn: "bad").isEmpty)
}

@Test func anUnknownLoadIsNotZero() {
    let days = [PlanDay(date: "2026-12-14", plannedLoad: 40, doneKm: 8, doneLoad: nil), PlanDay(date: "2026-12-15", doneLoad: 30)]
    let summary = PlanWeek.summary(days, loadBudget: 10)
    #expect(summary.doneLoad == nil && summary.loadProgress == 0 && !summary.isOverBudget && summary.doneKm == 8)
    let week = PlanWeek.dailyVolume([DayVolume(date: "2026-12-15", km: 5, load: 20)], endingOn: "2026-12-17", loadIsKnown: false)
    #expect(week.allSatisfy { $0.load == nil } && week.reduce(0) { $0 + $1.km } == 5)
}
