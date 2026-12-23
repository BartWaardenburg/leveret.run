import Foundation
import LeveretCore
import Testing

private let steps = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 900), target: .none),
    PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 240), target: .power(minWatts: 300, maxWatts: 320)),
]

private func plannedRun(date: String, name: String = "5 x 4 min threshold", onWatch: Bool = true) -> SharedSnapshot.PlannedRun {
    SharedSnapshot.PlannedRun(
        id: "run-\(date)",
        name: name,
        date: date,
        family: .reps,
        plannedMeters: 10_400,
        plannedSeconds: 3_300,
        steps: steps,
        onWatch: onWatch
    )
}

private func snapshot(
    source: SharedSnapshot.Source = .live,
    unit: DistanceUnitChoice = .km,
    fitness: SharedSnapshot.Fitness? = SharedSnapshot.Fitness(cpWatts: 305, wPrimeJoules: 18_400, form: -7, formDate: "2026-12-22"),
    upcoming: [SharedSnapshot.PlannedRun] = [plannedRun(date: "2026-12-26")],
    week: SharedSnapshot.Week? = SharedSnapshot.Week(startDate: "2026-12-21", doneKm: 24.7, plannedKm: 57.1)
) -> SharedSnapshot {
    SharedSnapshot(generatedAtMs: 1, source: source, distanceUnit: unit, fitness: fitness, upcoming: upcoming, week: week)
}

private let british = Locale(identifier: "en_GB")

/// The middle dot U+00B7 and the bullet U+2022, built from their code points.
private let separatorDots: [Character] = [0x00B7, 0x2022].compactMap(UnicodeScalar.init).map(Character.init)

// MARK: Fitness widget

@Test func theGoalPredictionOfTheServerIsTheLastRow() throws {
    var values = SharedSnapshot.Fitness(cpWatts: 305, goal: SharedSnapshot.GoalPrediction(distanceM: 21_097.5, seconds: 6121.53))
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: values), today: "2026-12-22"))
    #expect(content.goal == WidgetContent.Row(label: "Half marathon", value: "1:42:02"))
    #expect(content.accessibilityLabel.hasSuffix("Half marathon prediction 1:42:02."))
    values.goal = nil
    #expect(try #require(WidgetContent.fitness(snapshot: snapshot(fitness: values), today: "2026-12-22")).goal == nil)
    values.goal = SharedSnapshot.GoalPrediction(distanceM: 1e30, seconds: .infinity)
    #expect(try #require(WidgetContent.fitness(snapshot: snapshot(fitness: values), today: "2026-12-22")).goal == nil)
}

@Test func theFormOfTheWidgetFollowsEachRestDay() throws {
    let values = SharedSnapshot.Fitness(cpWatts: 305, fitness: 40, fatigue: 50, form: -10, formDate: "2026-12-22")
    let form = { (day: String) in WidgetContent.fitness(snapshot: snapshot(fitness: values), today: day)?.form.value }
    #expect(form("2026-12-22") == "\u{2212}10")
    #expect(form("2026-12-23") == "\u{2212}4")
    #expect(form("2026-12-27") == "+11")
    // A flight to the west gives an earlier day.
    #expect(form("2026-12-21") == "\u{2212}10")
}

@Test func aFormOfAnEarlierDayWithoutItsPartsIsNotTheFormOfToday() throws {
    let values = SharedSnapshot.Fitness(cpWatts: 305, form: -10, formDate: "2026-12-20")
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: values), today: "2026-12-22"))
    #expect(content.form.value == "-" && content.cpValue == "305")
}

@Test func theFitnessWidgetShowsEachValue() throws {
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(), today: "2026-12-22"))
    #expect(content.cpLabel == "CP")
    #expect(content.cpValue == "305")
    #expect(content.cpUnit == "W")
    #expect(content.wPrime == WidgetContent.Row(label: "W\u{2032}", value: "18.4 kJ"))
    #expect(content.form == WidgetContent.Row(label: "Form", value: "\u{2212}7"))
    #expect(content.isDemo == false)
    #expect(content.accessibilityLabel == "Critical power 305 watts. W prime 18.4 kilojoules. Form minus 7.")
}

@Test func theFitnessWidgetWithoutASnapshotOpensTheApp() {
    #expect(WidgetContent.fitness(snapshot: nil, today: "2026-12-22") == nil)
    #expect(WidgetContent.openAppTitle == "Open Leveret")
}

@Test func theFitnessWidgetWithoutACriticalPowerShowsAHyphen() throws {
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: SharedSnapshot.Fitness(wPrimeJoules: 18_400, form: 3)), today: "2026-12-22"))
    #expect(content.cpValue == "-")
    #expect(content.accessibilityLabel.hasPrefix("Critical power not known."))
}

@Test func theFitnessWidgetWithoutAFitShowsAHyphenForWPrime() throws {
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: SharedSnapshot.Fitness(cpWatts: 280)), today: "2026-12-22"))
    #expect(content.wPrime.value == "-")
    #expect(content.form.value == "-")
    let empty = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: nil), today: "2026-12-22"))
    #expect(empty.cpValue == "-")
    #expect(empty.wPrime.value == "-")
}

@Test(arguments: [
    (-7.4, "\u{2212}7", "minus 7"),
    (-0.4, "0", "0"),
    (0.0, "0", "0"),
    (4.6, "+5", "plus 5"),
])
func theFormIsASignedWholeNumber(form: Double, shown: String, spoken: String) throws {
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: SharedSnapshot.Fitness(cpWatts: 305, form: form)), today: "2026-12-22"))
    #expect(content.form.value == shown)
    #expect(content.accessibilityLabel.hasSuffix("Form \(spoken)."))
}

@Test func theCriticalPowerRoundsToAWholeNumber() throws {
    let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: SharedSnapshot.Fitness(cpWatts: 304.6)), today: "2026-12-22"))
    #expect(content.cpValue == "305")
}

@Test func demoValuesCarryTheDemoWord() throws {
    let fitness = try #require(WidgetContent.fitness(snapshot: snapshot(source: .demo), today: "2026-12-22"))
    #expect(fitness.isDemo)
    #expect(fitness.accessibilityLabel.hasSuffix("Demo values."))
    let next = try #require(WidgetContent.nextRun(snapshot: snapshot(source: .demo), today: "2026-12-22"))
    #expect(next.isDemo)
    #expect(WidgetContent.demoLabel == "Demo")
}

// MARK: Next run widget

@Test func theNextRunWidgetShowsTheRunAndTheWeek() throws {
    let content = try #require(WidgetContent.nextRun(snapshot: snapshot(), today: "2026-12-22", locale: british))
    let run = try #require(content.run)
    #expect(content.title == "5 x 4 min threshold")
    #expect(run.day == "Sat 26")
    #expect(run.distance == "10.4 km")
    #expect(run.onWatch)
    #expect(run.steps == steps)
    #expect(content.week.label == "Week")
    #expect(content.week.done == "24.7")
    #expect(content.week.planned == "/ 57.1 km")
    #expect(abs((content.week.fraction ?? 0) - 24.7 / 57.1) < 1e-9)
    #expect(content.accessibilityLabel == "Next run: 5 x 4 min threshold, Saturday 26, 10.4 kilometers, on Watch. Week: 24.7 of 57.1 kilometers.")
    #expect(WidgetContent.onWatchLabel == "On Watch")
}

@Test func aRunThatTheWatchDoesNotHoldHasNoBadge() throws {
    let content = try #require(WidgetContent.nextRun(snapshot: snapshot(upcoming: [plannedRun(date: "2026-12-22", onWatch: false)]), today: "2026-12-22", locale: british))
    #expect(content.run?.onWatch == false)
    #expect(content.run?.day == "Tue 22")
    #expect(!content.accessibilityLabel.contains("on Watch"))
}

@Test func theNextRunWidgetUsesMiles() throws {
    let content = try #require(WidgetContent.nextRun(snapshot: snapshot(unit: .mi), today: "2026-12-22"))
    #expect(content.run?.distance == "6.5 mi")
    #expect(content.week.done == "15.3")
    #expect(content.week.planned == "/ 35.5 mi")
    #expect(content.accessibilityLabel.contains("6.5 miles"))
    #expect(content.accessibilityLabel.hasSuffix("Week: 15.3 of 35.5 miles."))
}

@Test func theNextRunWidgetWithoutARunSaysNoRunPlanned() throws {
    let content = try #require(WidgetContent.nextRun(snapshot: snapshot(upcoming: []), today: "2026-12-22"))
    #expect(content.run == nil)
    #expect(content.title == "No run planned")
    #expect(content.accessibilityLabel.hasPrefix("No run planned."))
}

@Test func aRunOfYesterdayIsNotTheNextRun() throws {
    let upcoming = [plannedRun(date: "2026-12-21", name: "Easy"), plannedRun(date: "2026-12-23", name: "Long run")]
    let content = try #require(WidgetContent.nextRun(snapshot: snapshot(upcoming: upcoming), today: "2026-12-22"))
    #expect(content.title == "Long run")
    let later = try #require(WidgetContent.nextRun(snapshot: snapshot(upcoming: upcoming), today: "2026-12-24"))
    #expect(later.run == nil)
}

@Test func theWeekRowOutsideTheWeekShowsAHyphen() throws {
    let nextWeek = try #require(WidgetContent.nextRun(snapshot: snapshot(), today: "2026-12-28"))
    #expect(nextWeek.week.done == nil)
    #expect(nextWeek.week.planned == nil)
    #expect(nextWeek.week.fraction == nil)
    #expect(nextWeek.accessibilityLabel.hasSuffix("Week: not known."))
    let sunday = try #require(WidgetContent.nextRun(snapshot: snapshot(), today: "2026-12-27"))
    #expect(sunday.week.done == "24.7")
    let noWeek = try #require(WidgetContent.nextRun(snapshot: snapshot(week: nil), today: "2026-12-22"))
    #expect(noWeek.week.done == nil)
}

@Test func theWeekBarStaysInsideZeroToOne() throws {
    let over = try #require(WidgetContent.nextRun(
        snapshot: snapshot(week: SharedSnapshot.Week(startDate: "2026-12-21", doneKm: 70, plannedKm: 57.1)), today: "2026-12-22"
    ))
    #expect(over.week.fraction == 1)
    let unplanned = try #require(WidgetContent.nextRun(
        snapshot: snapshot(week: SharedSnapshot.Week(startDate: "2026-12-21", doneKm: 5, plannedKm: 0)), today: "2026-12-22"
    ))
    #expect(unplanned.week.fraction == 0)
}

@Test func theShortDayFollowsTheLocale() throws {
    let dutch = try #require(WidgetContent.nextRun(snapshot: snapshot(), today: "2026-12-22", locale: Locale(identifier: "nl_NL")))
    #expect(dutch.run?.day == "za 26")
    let english = try #require(WidgetContent.nextRun(snapshot: snapshot(), today: "2026-12-22", locale: british))
    #expect(english.run?.day == "Sat 26")
    for day in [dutch.run?.day, english.run?.day].compactMap({ $0 }) {
        #expect(!day.contains(where: separatorDots.contains), "\(day)")
    }
}

@Test func theNextRunWidgetWithoutASnapshotOpensTheApp() {
    #expect(WidgetContent.nextRun(snapshot: nil, today: "2026-12-22") == nil)
}

// MARK: Sync Live Activity

private func activity(
    _ phase: RecordingRelayProgress.Phase,
    fraction: Double = 0.72,
    isStale: Bool = false,
    routeName: String? = "Amstel Loop",
    unit: DistanceUnitChoice = .km
) -> WidgetContent.SyncActivity {
    WidgetContent.syncActivity(
        phase: phase,
        fraction: fraction,
        isStale: isStale,
        deviceLabel: "Watch Ultra",
        title: "5 x 4 min threshold",
        routeName: routeName,
        distanceM: 10_420,
        durationSec: 2_880,
        unit: unit
    )
}

@Test func aRunningSyncShowsTheDeviceAndThePercent() {
    let content = activity(.transferring)
    #expect(content.phase == .syncing)
    #expect(content.headline == "Syncing from Watch Ultra")
    #expect(content.message == nil)
    #expect(content.title == "5 x 4 min threshold")
    #expect(content.routeName == "Amstel Loop")
    #expect(content.percent == "72%")
    #expect(content.distance == "10.42")
    #expect(content.distanceUnit == "km")
    #expect(content.duration == "48:00")
    #expect(content.accessibilityLabel == "Syncing from Watch Ultra. 5 x 4 min threshold. Amstel Loop. 10.42 kilometers in 48:00. 72 percent.")
    #expect(activity(.uploading, fraction: 0.9).percent == "90%")
}

@Test func aFinishedSyncShowsOneHundredPercent() {
    let content = activity(.stored, fraction: 0.9)
    #expect(content.phase == .synced)
    #expect(content.headline == "Synced from Watch Ultra")
    #expect(content.percent == "100%")
    #expect(content.fraction == 1)
}

@Test func aStoppedSyncKeepsTheLastPercent() {
    let content = activity(.failed, fraction: 0.44)
    #expect(content.phase == .failed)
    #expect(content.headline == "Sync stopped")
    #expect(content.message == "The recording stays on the Watch.")
    #expect(content.percent == "44%")
}

@Test func staleContentWaitsForTheWatch() {
    let content = activity(.transferring, isStale: true)
    #expect(content.phase == .waiting)
    #expect(content.headline == "Waiting for Watch")
    #expect(content.percent == "72%")
    #expect(activity(.stored, isStale: true).phase == .synced)
}

@Test func theActivityUsesMilesAndWorksWithoutARoute() {
    let content = activity(.transferring, routeName: nil, unit: .mi)
    #expect(content.distance == "6.47")
    #expect(content.distanceUnit == "mi")
    #expect(content.routeName == nil)
    #expect(content.accessibilityLabel == "Syncing from Watch Ultra. 5 x 4 min threshold. 6.47 miles in 48:00. 72 percent.")
}

// MARK: Timeline

@Test func theTimelineHasNowAndSevenMidnights() throws {
    let zone = try #require(TimeZone(identifier: "Europe/Amsterdam"))
    let now = Date(timeIntervalSince1970: 1_766_412_000)
    let dates = WidgetContent.timelineDates(from: now, timeZone: zone)
    #expect(dates.count == 8)
    #expect(dates.first == now)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    for (index, date) in dates.dropFirst().enumerated() {
        #expect(calendar.dateComponents([.hour, .minute, .second], from: date) == DateComponents(hour: 0, minute: 0, second: 0))
        #expect(IsoDay.string(from: date, timeZone: zone) == IsoDay.adding(index + 1, to: IsoDay.string(from: now, timeZone: zone)))
    }
}

// MARK: Sample and separators

@Test func theSampleShowsTheBoardValues() throws {
    let sample = WidgetContent.sample(today: "2026-12-22")
    let fitness = try #require(WidgetContent.fitness(snapshot: sample, today: "2026-12-22"))
    #expect(fitness.cpValue == "305")
    let next = try #require(WidgetContent.nextRun(snapshot: sample, today: "2026-12-22", locale: british))
    #expect(next.run?.day == "Thu 24")
    #expect(next.week.done == "24.7")
    #expect(next.run?.steps.filter { $0.kind == .work }.count == 5)
}

@Test func noWidgetStringHoldsASeparatorDot() throws {
    let forbidden = separatorDots + ["\u{2014}"]
    var texts: [String] = [WidgetContent.openAppTitle, WidgetContent.demoLabel, WidgetContent.onWatchLabel, WidgetContent.missingValue]
    for source in [SharedSnapshot.Source.live, .demo] {
        for unit in DistanceUnitChoice.allCases {
            let value = snapshot(source: source, unit: unit)
            let fitness = try #require(WidgetContent.fitness(snapshot: value, today: "2026-12-22"))
            texts += [fitness.cpLabel, fitness.cpValue, fitness.cpUnit, fitness.wPrime.label, fitness.wPrime.value]
            texts += [fitness.form.label, fitness.form.value, fitness.accessibilityLabel]
            for today in ["2026-12-22", "2026-12-28"] {
                for locale in [british, Locale(identifier: "nl_NL"), Locale(identifier: "en_US")] {
                    let next = try #require(WidgetContent.nextRun(snapshot: value, today: today, locale: locale))
                    texts += [next.title, next.week.label, next.week.done, next.week.planned, next.accessibilityLabel].compactMap { $0 }
                    texts += [next.run?.day, next.run?.distance].compactMap { $0 }
                }
            }
        }
    }
    for phase in [RecordingRelayProgress.Phase.transferring, .uploading, .stored, .failed] {
        for isStale in [false, true] {
            let content = activity(phase, isStale: isStale)
            texts += [content.headline, content.message, content.title, content.routeName].compactMap { $0 }
            texts += [content.percent, content.distance, content.distanceUnit, content.duration, content.accessibilityLabel]
        }
    }
    for text in texts {
        #expect(!text.contains(where: forbidden.contains), "\(text)")
    }
}

// MARK: Corrupt values

private let corruptValues: [Double] = [1e30, -1e30, .nan, .infinity, -.infinity]

@Test func corruptFitnessValuesShowAHyphen() throws {
    for value in corruptValues {
        let fitness = SharedSnapshot.Fitness(cpWatts: value, wPrimeJoules: value, form: value, formDate: "2026-12-22")
        let content = try #require(WidgetContent.fitness(snapshot: snapshot(fitness: fitness), today: "2026-12-22"))
        #expect(content.cpValue == WidgetContent.missingValue)
        #expect(content.wPrime.value == WidgetContent.missingValue)
        #expect(content.form.value == WidgetContent.missingValue)
        #expect(content.accessibilityLabel == "Critical power not known. W prime not known. Form not known.")
    }
}

@Test func corruptDistancesShowAHyphen() throws {
    for value in corruptValues {
        let run = SharedSnapshot.PlannedRun(
            id: "corrupt",
            name: "5 x 4 min threshold",
            date: "2026-12-26",
            family: .reps,
            plannedMeters: value,
            plannedSeconds: value,
            steps: steps,
            onWatch: true
        )
        let week = SharedSnapshot.Week(startDate: "2026-12-21", doneKm: value, plannedKm: value)
        let content = try #require(WidgetContent.nextRun(snapshot: snapshot(upcoming: [run], week: week), today: "2026-12-22", locale: british))
        #expect(content.run?.distance == WidgetContent.missingValue)
        #expect(content.week.done == nil)
        #expect(content.week.planned == nil)
        #expect(content.week.fraction == nil)
        #expect(content.accessibilityLabel == "Next run: 5 x 4 min threshold, Saturday 26, on Watch. Week: not known.")
    }
}

@Test func corruptSyncValuesShowAHyphen() {
    for value in corruptValues {
        let content = WidgetContent.syncActivity(
            phase: .uploading,
            fraction: value,
            isStale: false,
            deviceLabel: "Watch Ultra",
            title: "Morning run",
            routeName: nil,
            distanceM: value,
            durationSec: value,
            unit: .km
        )
        #expect(content.distance == WidgetContent.missingValue)
        #expect(content.duration == WidgetContent.missingValue)
        #expect((0...1).contains(content.fraction))
    }
}
