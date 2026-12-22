import Foundation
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

private func scheduled(
    _ id: String, _ date: String, _ status: ScheduledRunStatus = .planned, km: Double? = nil, load: Double? = nil,
    routeId: String? = nil, runId: String? = nil, revision: Int = 1
) -> ScheduledRun {
    ScheduledRun(
        id: id, date: date, source: .template(templateId: "easy", values: [:]), workout: WorkoutTitle(name: id, family: .easy),
        routeId: routeId, status: status, runId: runId, revision: revision,
        totals: PlannedTotals(distanceM: km.map { $0 * 1000 }, load: load)
    )
}

@Test func theRowStatusFollowsTheRunAndTheDate() {
    let today = "2026-12-17"
    func status(_ run: ScheduledRun) -> PlanDayStatus { PlanWeek.status(of: .scheduled(run, doneKm: nil), today: today) }
    #expect(status(scheduled("a", "2026-12-15", .done, runId: "r")) == .done)
    #expect(status(scheduled("a", "2026-12-15")) == .missed)
    #expect(status(scheduled("a", today)) == .today)
    #expect(status(scheduled("a", "2026-12-19")) == .planned)
    #expect(status(scheduled("a", "2026-12-15", .skipped)) == .skipped)
    #expect(PlanWeek.status(of: .rest(date: today), today: today) == .rest)
    #expect(PlanWeek.status(of: .open(date: today, runs: []), today: today) == .done)
}

@Test func aDayHoldsEachScheduledRunAndTheRunsWithoutAPlan() {
    let days = PlanWeek.days(
        ["2026-12-14", "2026-12-15", "2026-12-16"],
        scheduled: [
            scheduled("am", "2026-12-14", .done, km: 8, runId: "r1"), scheduled("pm", "2026-12-14", km: 5),
            scheduled("late", "2026-12-15", .done, km: 10, runId: "r3"),
        ],
        recorded: [
            RecordedRun(id: "r1", date: "2026-12-14", km: 8.3), RecordedRun(id: "r2", date: "2026-12-14", km: 2),
            RecordedRun(id: "r3", date: "2026-12-16", km: 9),
        ],
        loads: ["2026-12-14": 40]
    )
    #expect(days[0].entries.map(\.id) == ["am", "pm", "open-2026-12-14"])
    #expect(days[0].entries.map(\.km) == [8.3, 5, 2])
    #expect(days[0].doneKm == 10.3 && days[0].doneLoad == 40)
    // The run of another day gives its distance to the plan, and counts on its own day.
    #expect(days[1].entries.map(\.km) == [9] && days[1].doneKm == 0)
    #expect(days[2].entries == [.rest(date: "2026-12-16")] && days[2].doneKm == 9)
}

@Test func theSummaryLeavesSkippedRunsOutOfThePlan() {
    func summary(_ runs: [ScheduledRun], budget: Double) -> PlanWeekSummary {
        let dates = PlanWeek.dates(weekContaining: "2026-12-14")
        let days = PlanWeek.days(
            dates, scheduled: runs, recorded: [RecordedRun(id: "r1", date: "2026-12-14", km: 8.4), RecordedRun(id: "r2", date: "2026-12-16", km: 12)],
            loads: ["2026-12-14": 42, "2026-12-16": 95]
        )
        return PlanWeek.summary(days, loadBudget: budget)
    }
    let runs = [
        scheduled("a", "2026-12-14", .done, km: 8, load: 40, runId: "r1"), scheduled("b", "2026-12-16", .done, km: 12, load: 90, runId: "r2"),
        scheduled("c", "2026-12-18", .skipped, km: 10, load: 70), scheduled("d", "2026-12-20", km: 24, load: 150),
    ]
    let week = summary(runs, budget: 300)
    #expect(week.plannedKm == 44 && abs(week.doneKm - 20.4) < 1e-9)
    #expect(week.plannedLoad == 280 && week.doneLoad == 137)
    #expect(abs(week.kmProgress - 20.4 / 44) < 1e-12 && abs(week.loadProgress - 137.0 / 280) < 1e-12)
    #expect(!week.isOverBudget && summary(runs, budget: 100).isOverBudget)
    // A server without a critical power knows no planned load. That is not a load of zero.
    let unknown = summary([scheduled("a", "2026-12-14"), scheduled("c", "2026-12-18", .skipped, km: 1, load: 1)], budget: 0)
    #expect(unknown.plannedLoad == nil && unknown.plannedKm == nil && unknown.kmProgress == 0)
    #expect(summary([], budget: 0).plannedKm == 0)
}

@Test func aMoveOfASkippedRunTakesTheSkipToTheNewDay() {
    let skipped = scheduled("a", "2026-12-17", .skipped, routeId: "heath", revision: 3)
    let other = scheduled("b", "2026-12-18", routeId: "canal", revision: 2)
    let source = WorkoutSource.template(templateId: "easy", values: [:])
    #expect(PlanWeek.swapTarget(for: skipped, on: "2026-12-18", in: [skipped, other]) == other)
    #expect(PlanWeek.move(skipped, to: "2026-12-18", in: [skipped, other]) == [
        .put(id: "a", ScheduledRunWrite(date: "2026-12-18", source: source, routeId: "heath", isSkipped: true, baseRevision: 3)),
        .put(id: "b", ScheduledRunWrite(date: "2026-12-17", source: source, routeId: "canal", isSkipped: false, baseRevision: 2)),
    ])
}

@Test func aMoveSwapsOnlyWithAPlannedRun() {
    let run = scheduled("a", "2026-12-17")
    for status in [ScheduledRunStatus.done, .skipped] {
        #expect(PlanWeek.move(run, to: "2026-12-18", in: [run, scheduled("b", "2026-12-18", status)]).map(\.id) == ["a"])
    }
    #expect(PlanWeek.move(run, to: "2026-12-17", in: [run]).isEmpty)
    #expect(PlanWeek.move(run, to: "bad", in: [run]).isEmpty)
    #expect(PlanWeek.move(scheduled("a", "2026-12-17", .done), to: "2026-12-18", in: []).isEmpty)
}

@Test func theUpcomingRunsLeaveOutSkippedAndDoneRuns() {
    let runs = [
        scheduled("later", "2026-12-20"), scheduled("today", "2026-12-17"), scheduled("skip", "2026-12-18", .skipped),
        scheduled("done", "2026-12-19", .done), scheduled("old", "2026-12-16"),
    ]
    #expect(PlanWeek.upcoming(runs, recorded: [], today: "2026-12-17").map(\.id) == ["today", "later"])
    let ran = [RecordedRun(id: "r", date: "2026-12-17", km: 5)]
    #expect(PlanWeek.upcoming(runs, recorded: ran, today: "2026-12-17").map(\.id) == ["later"])
}

@Test func aRecordedRunHidesOnlyTheWorkoutOfAClearPair() {
    let today = "2026-12-17"
    let evening = scheduled("evening", today)
    func upcoming(_ runs: [ScheduledRun], _ recorded: [RecordedRun]) -> [String] {
        PlanWeek.upcoming(runs, recorded: recorded, today: today).map(\.id)
    }
    let free = RecordedRun(id: "free", date: today, km: 5)
    let morning = scheduled("morning", today, .done, runId: "r")
    #expect(upcoming([morning, evening], [RecordedRun(id: "r", date: today, km: 5)]) == ["evening"])
    // The plan of this recording is on a day that the phone does not hold.
    #expect(upcoming([evening], [RecordedRun(id: "far", date: today, km: 5, scheduledRunId: "other")]) == ["evening"])
    #expect(upcoming([evening], [free]).isEmpty)
    #expect(upcoming([morning, evening], [RecordedRun(id: "r", date: today, km: 5), free]).isEmpty)
    #expect(upcoming([evening], [free, RecordedRun(id: "free-2", date: today, km: 3)]) == ["evening"])
    #expect(upcoming([evening, scheduled("night", today)], [free]) == ["evening", "night"])
}

@Test func aLateAnswerKeepsTheHigherRevision() {
    func window() -> ScheduledWindow {
        ScheduledWindow(from: "2026-12-14", to: "2026-12-27", runs: [scheduled("a", "2026-12-20", revision: 3), scheduled("b", "2026-12-21")])
    }
    var late = window()
    late.merge([scheduled("a", "2026-12-18", revision: 2)])
    #expect(late == window())
    late.merge([scheduled("a", "2027-02-01", revision: 2)])
    #expect(late == window())
    late.merge([scheduled("a", "2026-12-18", revision: 4)])
    #expect(late.runs.map(\.date) == ["2026-12-18", "2026-12-21"])
    // A read during the deletion can show a newer run.
    late.merge([], deletedIds: ["b"], sawRead: true)
    #expect(late.runs.map(\.id) == ["a", "b"])
    late.merge([], deletedIds: ["b"])
    #expect(late.runs.map(\.id) == ["a"])
}

@Test func aDeletedRouteLeavesItsRuns() {
    var window = ScheduledWindow(
        from: "2026-12-14", to: "2026-12-27",
        runs: [scheduled("a", "2026-12-18", routeId: "heath", revision: 2), scheduled("b", "2026-12-19", routeId: "canal")]
    )
    window.releaseRoute("heath")
    #expect(window.runs.map(\.routeId) == [nil, "canal"] && window.runs.map(\.revision) == [3, 1])
}

@Test func aReadTellsWhichRunsAreGone() {
    let earlier = ScheduledWindow(
        from: "2026-12-07", to: "2026-12-27", runs: [scheduled("old", "2026-12-08"), scheduled("a", "2026-12-18"), scheduled("b", "2026-12-19")]
    )
    let now = ScheduledWindow(from: "2026-12-14", to: "2027-01-03", runs: [scheduled("b", "2026-12-20", revision: 2)])
    #expect(now.runsLost(since: earlier) == ["a"])
    #expect(now.runsLost(since: nil).isEmpty)
}

@Test func theWindowHoldsTheShownWeekAndTheCurrentWeek() throws {
    let near = try #require(ScheduledWindow.range(shown: "2026-12-17", today: "2026-12-17"))
    #expect(near == ("2026-12-07", "2026-12-27"))
    let far = try #require(ScheduledWindow.range(shown: "2027-01-13", today: "2026-12-17"))
    #expect(far == ("2026-12-07", "2027-01-24"))
    let edge = try #require(ScheduledWindow.range(shown: IsoDay.adding(ScheduledWindow.weeksFromToday * 7, to: "2026-12-17") ?? "", today: "2026-12-17"))
    #expect((IsoDay.epochDay(edge.to) ?? 0) - (IsoDay.epochDay(edge.from) ?? 0) <= 400)
    var window = ScheduledWindow(from: near.from, to: near.to, runs: [scheduled("b", "2026-12-18"), scheduled("a", "2026-12-17")])
    #expect(window.covers(weekContaining: "2026-12-26") && !window.covers(weekContaining: "2026-12-28"))
    window.merge([scheduled("b", "2026-12-16", revision: 2), scheduled("a", "2027-02-01", revision: 2)])
    #expect(window.runs.map(\.id) == ["b"] && window.runs[0].revision == 2)
    window.merge([], deletedIds: ["b"])
    #expect(window.runs.isEmpty)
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
    let days = PlanWeek.days(["2026-12-14"], scheduled: [], recorded: [RecordedRun(id: "r", date: "2026-12-14", km: 8)], loads: nil)
    let summary = PlanWeek.summary(days, loadBudget: 10)
    #expect(summary.doneLoad == nil && summary.loadProgress == 0 && !summary.isOverBudget && summary.doneKm == 8)
    let week = PlanWeek.dailyVolume([DayVolume(date: "2026-12-15", km: 5, load: 20)], endingOn: "2026-12-17", loadIsKnown: false)
    #expect(week.allSatisfy { $0.load == nil } && week.reduce(0) { $0 + $1.km } == 5)
}

@Test func aRecordedRunLinksOnlyToTheOneWorkoutOfItsDay() {
    let date = "2026-12-17"
    func link(_ scheduledRuns: [ScheduledRun], _ recorded: [String]) -> ScheduledRunOperation? {
        let runs = recorded.map { RecordedRun(id: $0, date: date, km: 5) }
        return PlanWeek.link(in: PlanWeek.days([date], scheduled: scheduledRuns, recorded: runs, loads: nil)[0])
    }
    let plan = scheduled("a", date, .skipped, routeId: "heath", revision: 2)
    var expected = ScheduledRunWrite(date: date, source: plan.source, routeId: "heath", baseRevision: 2)
    expected.linkedRunId = "r1"
    #expect(link([plan], ["r1"]) == .put(id: "a", expected))
    #expect(link([plan], ["r1", "r2"]) == nil)
    #expect(link([plan, scheduled("b", date)], ["r1"]) == nil)
    #expect(link([plan], []) == nil && link([], ["r1"]) == nil)
    #expect(link([scheduled("a", date, .done, runId: "r1")], ["r1"]) == nil)
}

/// The window of an answer that has the runs `ids` and names the runs `unreadable`.
private func answered(_ from: String, _ to: String, _ runs: [ScheduledRun], unreadable: [String] = [], after earlier: ScheduledWindow?) -> ScheduledWindow {
    ScheduledWindow(from: from, to: to, answer: ListAnswer(runs, unreadableIds: unreadable), after: earlier)
}

@Test func anUnreadableRunStaysUntilTheServerAnswersForItsDay() throws {
    let (far, near) = (scheduled("far", "2027-02-10"), scheduled("near", "2026-12-23"))
    let first = answered("2027-02-01", "2027-02-14", [far], after: nil)
    let named = answered("2027-02-01", "2027-02-14", [], unreadable: ["far"], after: first)
    #expect(named.runs == [far] && named.unreadable == [far])
    // Another week, also after a restart from the cache, does not end the copy, and it does not show the run.
    let cached = try JSONDecoder().decode(ScheduledWindow.self, from: JSONEncoder().encode(named))
    let other = answered("2026-12-14", "2027-01-03", [near], after: cached)
    #expect(other.runs == [near] && other.unreadable == [far])
    #expect(answered("2027-02-01", "2027-02-14", [], unreadable: ["far"], after: other).runs == [far])
    #expect(answered("2027-02-01", "2027-02-14", [], after: other) == ScheduledWindow(from: "2027-02-01", to: "2027-02-14", runs: []))
    // A run that moved to a day of the answer is readable again.
    var moved = far
    (moved.date, moved.revision) = ("2026-12-24", 2)
    let readable = answered("2026-12-14", "2027-01-03", [near, moved], after: other)
    #expect(readable.runs == [near, moved] && readable.unreadable.isEmpty)
}

@Test func aStoredWriteMakesARunReadable() {
    let run = scheduled("a", "2026-12-23")
    let window = answered("2026-12-14", "2027-01-03", [], unreadable: ["a"], after: answered("2026-12-14", "2027-01-03", [run], after: nil))
    var (stored, deleted) = (window, window)
    var newer = run
    newer.revision = 2
    stored.merge([newer])
    #expect(stored.runs == [newer] && stored.unreadable.isEmpty)
    deleted.merge([], deletedIds: ["a"])
    #expect(deleted.runs.isEmpty && deleted.unreadable.isEmpty)
}
