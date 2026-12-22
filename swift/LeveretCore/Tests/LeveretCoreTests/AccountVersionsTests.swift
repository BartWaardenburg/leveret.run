import LeveretCore
import Testing

/// Takes `documents` of the request `number`. Returns `true` for each document that was taken.
private func take(_ versions: inout AccountVersions, _ documents: [AccountVersions.Document], from number: Int) -> [Bool] {
    documents.map { versions.accept($0, from: number) }
}

/// Takes the runs and both totals of a new refresh, with a change of the measured values of a run.
private func takeAll(_ versions: inout AccountVersions) {
    let number = versions.beginRefresh()
    let runs = take(&versions, [.runs], from: number)
    versions.recordMeasuredChange()
    let totals = take(&versions, [.fitness, .records], from: number)
    #expect(runs + totals == [true, true, true])
}

@Test func aResponseNeverReplacesALaterWrite() {
    var versions = AccountVersions()
    let refresh = versions.beginRefresh()
    versions.recordWrite(.runs)
    // A write of the runs says nothing about the shoes.
    let early = take(&versions, [.runs, .shoes], from: refresh)
    #expect(early == [false, true])
    let next = versions.beginRefresh()
    let late = take(&versions, [.runs], from: next)
    #expect(late == [true])
}

@Test func aPredictionFromBeforeAChangeOfTheRunsIsNotCurrent() {
    var versions = AccountVersions()
    let refresh = versions.beginRefresh()
    let first = take(&versions, [.runs, .prediction], from: refresh)
    #expect(first == [true, true] && versions.predictionIsCurrent)
    versions.recordWrite(.runs)
    versions.recordMeasuredChange()
    #expect(!versions.predictionIsCurrent)
    let request = versions.beginRequest()
    let later = take(&versions, [.prediction], from: request)
    #expect(later == [true] && versions.predictionIsCurrent)
    // The rule also holds for the numbers of the cache.
    #expect(!AccountVersions(runsMeasuredAt: 5, fitness: 5, records: 5, prediction: 4).predictionIsCurrent)
    #expect(AccountVersions(runsMeasuredAt: 5, fitness: 5, records: 5, prediction: 5).predictionIsCurrent)
}

@Test func aResponseNeverReplacesALaterRefresh() {
    var versions = AccountVersions()
    let first = versions.beginRefresh()
    let second = versions.beginRefresh()
    #expect(!versions.isLatest(refresh: first) && versions.isLatest(refresh: second))
    let runs = take(&versions, [.runs], from: second) + take(&versions, [.runs], from: first)
    #expect(runs == [true, false])
    // A request for one document does not end the refresh.
    let request = versions.beginRequest()
    #expect(versions.isLatest(refresh: second))
    let plan = take(&versions, [.plan], from: request) + take(&versions, [.plan], from: second)
    #expect(plan == [true, false])
}

@Test func theTotalsAreCurrentOnlyAfterBothCameFromARefreshAfterTheWrite() {
    var versions = AccountVersions()
    #expect(versions.totalsAreCurrent)
    takeAll(&versions)
    #expect(versions.totalsAreCurrent)

    let early = versions.beginRefresh()
    versions.recordWrite(.runs)
    versions.recordMeasuredChange()
    #expect(!versions.totalsAreCurrent)
    // The refresh started before the write, so its totals can be of the old runs.
    _ = take(&versions, [.fitness, .records], from: early)
    #expect(!versions.totalsAreCurrent)

    let late = versions.beginRefresh()
    _ = take(&versions, [.runs, .fitness], from: late)
    #expect(!versions.totalsAreCurrent)
    _ = take(&versions, [.records], from: late)
    #expect(versions.totalsAreCurrent)
}

@Test func theTotalsOfARefreshCountOnlyWithItsRuns() {
    var versions = AccountVersions()
    takeAll(&versions)
    // A trim on this phone. The totals of its refresh fail.
    versions.recordWrite(.runs)
    versions.recordMeasuredChange()
    // Another client changes the run. The next refresh gives both totals, but its runs fail.
    let withoutRuns = versions.beginRefresh()
    let refused = take(&versions, [.fitness, .records], from: withoutRuns)
    #expect(refused == [false, false])
    #expect(!versions.totalsAreCurrent)

    // A write during the refresh keeps its runs out, so its totals stay out too.
    let overtaken = versions.beginRefresh()
    versions.recordWrite(.runs)
    let late = take(&versions, [.runs, .fitness, .records], from: overtaken)
    #expect(late == [false, false, false])

    takeAll(&versions)
    #expect(versions.totalsAreCurrent)
}

@Test func aRunListWithoutATotalKeepsTheTotalsOnlyForTheSameRuns() {
    var versions = AccountVersions()
    takeAll(&versions)
    let sameRuns = versions.beginRefresh()
    _ = take(&versions, [.runs, .fitness], from: sameRuns)
    #expect(versions.totalsAreCurrent)

    let otherRuns = versions.beginRefresh()
    _ = take(&versions, [.runs], from: otherRuns)
    versions.recordMeasuredChange()
    _ = take(&versions, [.fitness], from: otherRuns)
    #expect(!versions.totalsAreCurrent)
}

@Test func anEditWithoutAMeasuredChangeKeepsTheTotals() {
    var versions = AccountVersions()
    takeAll(&versions)
    versions.recordWrite(.runs)
    #expect(versions.totalsAreCurrent)
}

@Test func theCachedVersionsKeepTheMarkAfterARestart() {
    var stale = AccountVersions(runsMeasuredAt: 9, fitness: 9, records: 4)
    #expect(!stale.totalsAreCurrent)
    // The numbers go on after the greatest cached number, so a new refresh counts as later.
    takeAll(&stale)
    #expect(stale.totalsAreCurrent && stale.runsMeasuredAt > 9)
    #expect(AccountVersions(runsMeasuredAt: 4, fitness: 9, records: 4).totalsAreCurrent)
    #expect(!AccountVersions(runsMeasuredAt: 4, fitness: nil, records: 4).totalsAreCurrent)
    #expect(AccountVersions(runsMeasuredAt: nil, fitness: nil, records: nil).totalsAreCurrent)
}
