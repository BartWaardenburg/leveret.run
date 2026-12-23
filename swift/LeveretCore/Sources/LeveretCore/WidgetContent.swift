import Foundation

/// The view models and all strings of the Home Screen widgets and the sync Live Activity.
///
/// The widget extension draws these values and adds no text of its own. Two facts on one line are two
/// separate strings, so no string holds a separator character.
public enum WidgetContent {
    /// The title of a widget without a snapshot.
    public static let openAppTitle = "Open Leveret"
    /// The word that marks demo values.
    public static let demoLabel = "Demo"
    /// The text of the badge of a run that the watch holds.
    public static let onWatchLabel = "On Watch"
    /// The text for a value that is not known.
    public static let missingValue = "-"

    // MARK: Fitness widget

    /// One labelled value of the table of the fitness widget.
    public struct Row: Hashable, Sendable {
        public let label: String
        public let value: String

        public init(label: String, value: String) {
            self.label = label
            self.value = value
        }
    }

    /// The small widget: the critical power, the anaerobic capacity, the form and the goal prediction.
    public struct Fitness: Hashable, Sendable {
        /// The label of the main value, `CP`.
        public let cpLabel: String
        /// The critical power as a whole number, or a hyphen.
        public let cpValue: String
        /// The unit of the critical power, `W`.
        public let cpUnit: String
        /// The anaerobic capacity in kilojoules with one decimal, for example `18.4 kJ`.
        public let wPrime: Row
        /// The form as a signed whole number, for example `−7`.
        public let form: Row
        /// The short goal distance with the predicted time, for example `Half` and `1:42:02`, or `nil` without a goal.
        public let goal: Row?
        public let isDemo: Bool
        /// The text that VoiceOver reads for the full widget.
        public let accessibilityLabel: String
    }

    /// Returns the form of `today`, with a rest day for each day after the day of `values`.
    ///
    /// Returns `nil` when `values` are from an earlier day and have no fitness and fatigue to carry to `today`.
    private static func form(of values: SharedSnapshot.Fitness?, today: String) -> Double? {
        guard let values, let form = values.form else { return nil }
        guard let date = values.formDate, date < today else { return form }
        guard let fitness = bounded(values.fitness), let fatigue = bounded(values.fatigue) else { return nil }
        let day = FitnessModel.Day(date: date, load: 0, fitness: fitness, fatigue: fatigue, form: form)
        return FitnessModel.extended([day], through: today).last?.form
    }

    /// Returns the fitness widget values of the day `today` (`yyyy-MM-dd`), or `nil` without a snapshot. The widget then
    /// shows ``openAppTitle``.
    public static func fitness(snapshot: SharedSnapshot?, today: String) -> Fitness? {
        guard let snapshot else { return nil }
        let values = snapshot.fitness
        let cp = wholeNumber(values?.cpWatts)
        let wPrime = bounded(values?.wPrimeJoules).map { RunFormat.fixed($0 / 1000, digits: 1) }
        let form = bounded(form(of: values, today: today)).flatMap(signedWhole)

        var spoken = ["Critical power \(cp.map { "\($0) watts" } ?? "not known")."]
        spoken.append("W prime \(wPrime.map { "\($0) kilojoules" } ?? "not known").")
        spoken.append("Form \(form.map(\.spoken) ?? "not known").")
        let goal = values?.goal.flatMap { goal -> Row? in
            guard let meters = bounded(goal.distanceM), let seconds = bounded(goal.seconds) else { return nil }
            let name = RaceDistance.name(meters: meters, unit: snapshot.distanceUnit)
            let time = RunFormat.duration(seconds: seconds)
            spoken.append("\(name) prediction \(time).")
            // The row is too narrow for the full name.
            return Row(label: name == "Half marathon" ? "Half" : name, value: time)
        }
        if snapshot.source == .demo { spoken.append("\(demoLabel) values.") }

        return Fitness(
            cpLabel: "CP",
            cpValue: cp ?? missingValue,
            cpUnit: "W",
            wPrime: Row(label: "W\u{2032}", value: wPrime.map { "\($0) kJ" } ?? missingValue),
            form: Row(label: "Form", value: form?.shown ?? missingValue),
            goal: goal,
            isDemo: snapshot.source == .demo,
            accessibilityLabel: spoken.joined(separator: " ")
        )
    }

    // MARK: Next run widget

    /// The planned run of the medium widget.
    public struct NextRun: Hashable, Sendable {
        /// The name of the run.
        public let title: String
        /// The short weekday and the day of the month in the order of the locale, for example `Sat 19` or `za 19`.
        public let day: String
        /// The planned distance with its unit, for example `10.4 km`, or a hyphen.
        public let distance: String
        public let onWatch: Bool
        public let steps: [PreparedStep]
    }

    /// The week row of the medium widget.
    public struct Week: Hashable, Sendable {
        /// The label of the row, `Week`.
        public let label: String
        /// The done distance, for example `24.7`, or `nil` when the entry day is outside the week of the snapshot.
        public let done: String?
        /// The planned distance with its unit, for example `/ 57.1 km`, only the unit when the plan has no
        /// distance, or `nil` outside the week.
        public let planned: String?
        /// The done share of the planned distance, from 0 to 1, or `nil` outside the week.
        public let fraction: Double?
    }

    /// The medium widget: the next planned run and the distance of the week.
    public struct NextRunCard: Hashable, Sendable {
        /// The next run, or `nil` when no run is planned from the entry day.
        public let run: NextRun?
        /// The name of the run, or `No run planned`.
        public let title: String
        public let week: Week
        public let isDemo: Bool
        /// The text that VoiceOver reads for the full widget.
        public let accessibilityLabel: String
    }

    /// Returns the next run widget values for the entry day `today` (`yyyy-MM-dd`), or `nil` without a snapshot.
    ///
    /// The next run is the first upcoming run on or after `today`. The week row shows its numbers only when
    /// `today` is inside the week of the snapshot. `locale` sets the words and the order of the short day.
    public static func nextRun(snapshot: SharedSnapshot?, today: String, locale: Locale = .current) -> NextRunCard? {
        guard let snapshot else { return nil }
        let unit = snapshot.distanceUnit
        let run = snapshot.upcoming.first { $0.date >= today }.map { planned in
            NextRun(
                title: planned.name,
                day: shortDay(planned.date, locale: locale),
                distance: distanceWithUnit(meters: planned.plannedMeters, unit: unit),
                onWatch: planned.onWatch,
                steps: planned.steps
            )
        }
        let week = weekRow(snapshot.week, unit: unit, today: today)

        var spoken: [String] = []
        if let run, let planned = snapshot.upcoming.first(where: { $0.date >= today }) {
            var parts = ["Next run: \(run.title)", longDay(planned.date)]
            if let meters = bounded(planned.plannedMeters) {
                parts.append("\(RunFormat.distance(meters: meters, unit: unit)) \(spokenUnit(unit))")
            }
            if run.onWatch { parts.append("on Watch") }
            spoken.append(parts.joined(separator: ", ") + ".")
        } else {
            spoken.append("No run planned.")
        }
        if let done = week.done {
            let planned = bounded(snapshot.week?.plannedKm).map { " of " + RunFormat.distance(meters: $0 * 1000, unit: unit) } ?? ""
            spoken.append("Week: \(done)\(planned) \(spokenUnit(unit)).")
        } else {
            spoken.append("Week: not known.")
        }
        if snapshot.source == .demo { spoken.append("\(demoLabel) values.") }

        return NextRunCard(
            run: run,
            title: run?.title ?? "No run planned",
            week: week,
            isDemo: snapshot.source == .demo,
            accessibilityLabel: spoken.joined(separator: " ")
        )
    }

    // MARK: Sync Live Activity

    /// The phase of the sync Live Activity as the views show it.
    public enum SyncDisplayPhase: Hashable, Sendable {
        case syncing
        case synced
        case failed
        /// The content is older than its stale date: the watch sent no news for a while.
        case waiting
    }

    /// The texts of the sync Live Activity.
    public struct SyncActivity: Hashable, Sendable {
        public let phase: SyncDisplayPhase
        /// For example `Syncing from Watch Ultra`.
        public let headline: String
        /// A second line under the headline for a sync that stopped, or `nil`.
        public let message: String?
        /// The name of the run.
        public let title: String
        /// The name of the route, or `nil` when the phone does not know it.
        public let routeName: String?
        /// The whole percent of the bar, for example `72%`.
        public let percent: String
        /// The distance without its unit, for example `10.42`.
        public let distance: String
        /// The unit of the distance, `km` or `mi`.
        public let distanceUnit: String
        /// The duration, for example `48:00`.
        public let duration: String
        /// The share of the bar, from 0 to 1.
        public let fraction: Double
        /// The text that VoiceOver reads for the full activity.
        public let accessibilityLabel: String
    }

    /// Returns the texts of the sync Live Activity.
    ///
    /// - Parameter isStale: `true` when the system marks the content as stale.
    public static func syncActivity(
        phase: RecordingRelayProgress.Phase,
        fraction: Double,
        isStale: Bool,
        deviceLabel: String,
        title: String,
        routeName: String?,
        distanceM: Double,
        durationSec: Double,
        unit: DistanceUnitChoice
    ) -> SyncActivity {
        let shownFraction = phase == .stored ? 1 : clampedFraction(fraction)
        let percent = SyncActivityPlan.wholePercent(shownFraction)
        let display: SyncDisplayPhase
        switch phase {
        case .stored: display = .synced
        case .failed: display = .failed
        case .transferring, .uploading: display = isStale ? .waiting : .syncing
        }
        let headline: String
        let message: String?
        switch display {
        case .syncing:
            headline = "Syncing from \(deviceLabel)"
            message = nil
        case .synced:
            headline = "Synced from \(deviceLabel)"
            message = nil
        case .failed:
            headline = "Sync stopped"
            message = "The recording stays on the Watch."
        case .waiting:
            headline = "Waiting for Watch"
            message = nil
        }
        let distance = bounded(distanceM).map { RunFormat.distance(meters: $0, unit: unit, digits: 2) } ?? missingValue
        let duration = bounded(durationSec).map { RunFormat.duration(seconds: $0) } ?? missingValue
        var spoken = [headline + ".", message, "\(title).", routeName.map { "\($0)." }]
            .compactMap { $0 }
        spoken.append("\(distance) \(spokenUnit(unit)) in \(duration).")
        spoken.append("\(percent) percent.")
        return SyncActivity(
            phase: display,
            headline: headline,
            message: message,
            title: title,
            routeName: routeName,
            percent: "\(percent)%",
            distance: distance,
            distanceUnit: unitText(unit),
            duration: duration,
            fraction: shownFraction,
            accessibilityLabel: spoken.joined(separator: " ")
        )
    }

    // MARK: Timeline

    /// Returns the dates of the widget timeline: `now`, then each of the next 7 local midnights in `timeZone`.
    public static func timelineDates(from now: Date, timeZone: TimeZone = .current) -> [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let midnight = calendar.startOfDay(for: now)
        let midnights = (1...7).compactMap { calendar.date(byAdding: .day, value: $0, to: midnight) }
        return [now] + midnights
    }

    // MARK: Sample

    /// Fixed sample values for the widget gallery and the placeholder, around the day `today` (`yyyy-MM-dd`).
    public static func sample(today: String) -> SharedSnapshot {
        let runDay = IsoDay.adding(2, to: today) ?? today
        let monday = PlanWeek.dates(weekContaining: today).first ?? today
        let rep = PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 240), target: .power(minWatts: 300, maxWatts: 320))
        let jog = PreparedStep(name: "Recovery", kind: .recovery, end: .time(seconds: 120), target: .none)
        var steps = [PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 900), target: .none)]
        for index in 0..<5 {
            steps.append(rep)
            if index < 4 { steps.append(jog) }
        }
        steps.append(PreparedStep(name: "Cool-down", kind: .coolDown, end: .time(seconds: 600), target: .none))
        return SharedSnapshot(
            generatedAtMs: 0,
            source: .live,
            distanceUnit: .km,
            fitness: SharedSnapshot.Fitness(cpWatts: 305, wPrimeJoules: 18_400, form: -7, formDate: today, goal: SharedSnapshot.GoalPrediction(distanceM: 21_097.5, seconds: 5710)),
            upcoming: [
                SharedSnapshot.PlannedRun(
                    id: "sample",
                    name: "5 x 4 min threshold",
                    date: runDay,
                    family: .reps,
                    plannedMeters: 10_400,
                    plannedSeconds: WorkoutStripLayout.seconds(steps).reduce(0, +),
                    steps: steps,
                    onWatch: true
                ),
            ],
            week: SharedSnapshot.Week(startDate: monday, doneKm: 24.7, plannedKm: 57.1)
        )
    }

    // MARK: Private

    /// The largest magnitude that a widget formats. A corrupt snapshot can hold values such as `1e30`, and the
    /// conversion of such a value to `Int` stops the process. A larger value shows as a hyphen.
    private static let largestValue = 1_000_000.0

    private static let longWeekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

    private static func weekRow(_ week: SharedSnapshot.Week?, unit: DistanceUnitChoice, today: String) -> Week {
        guard let week,
              let doneKm = bounded(week.doneKm),
              week.plannedKm == nil || bounded(week.plannedKm) != nil,
              let start = IsoDay.epochDay(week.startDate),
              let day = IsoDay.epochDay(today),
              (start..<(start + 7)).contains(day)
        else {
            return Week(label: "Week", done: nil, planned: nil, fraction: nil)
        }
        let plannedKm = bounded(week.plannedKm)
        let fraction = plannedKm.map { $0 > 0 ? min(1, max(0, doneKm / $0)) : 0 } ?? 0
        return Week(
            label: "Week",
            done: RunFormat.distance(meters: doneKm * 1000, unit: unit),
            planned: plannedKm.map { "/ \(RunFormat.distance(meters: $0 * 1000, unit: unit)) \(unitText(unit))" } ?? unitText(unit),
            fraction: fraction.isFinite ? fraction : 0
        )
    }

    /// Returns `value` when it is finite and not larger than ``largestValue``, otherwise `nil`.
    private static func bounded(_ value: Double?) -> Double? {
        guard let value, value.isFinite, abs(value) <= largestValue else { return nil }
        return value
    }

    private static func wholeNumber(_ value: Double?) -> String? {
        bounded(value).map { RunFormat.fixed($0, digits: 0) }
    }

    private static func distanceWithUnit(meters: Double?, unit: DistanceUnitChoice) -> String {
        guard let meters = bounded(meters) else { return missingValue }
        return "\(RunFormat.distance(meters: meters, unit: unit)) \(unitText(unit))"
    }

    /// A signed whole number: `−7` with the minus sign U+2212, `0`, or `+4`.
    private static func signedWhole(_ value: Double) -> (shown: String, spoken: String)? {
        guard value.isFinite, abs(value) <= largestValue else { return nil }
        let whole = Int(value.rounded())
        if whole < 0 { return ("\u{2212}\(-whole)", "minus \(-whole)") }
        if whole > 0 { return ("+\(whole)", "plus \(whole)") }
        return ("0", "0")
    }

    /// The short weekday and the day of the month in the words and the order of `locale`, for example `Sat 26`
    /// in `en_GB` and `za 26` in `nl_NL`.
    private static func shortDay(_ date: String, locale: Locale) -> String {
        guard let day = IsoDay.epochDay(date), let utc = TimeZone(identifier: "UTC") else { return date }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        calendar.locale = locale
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.locale = locale
        formatter.timeZone = utc
        formatter.setLocalizedDateFormatFromTemplate("EEEd")
        return formatter.string(from: Date(timeIntervalSince1970: Double(day) * 86_400))
    }

    private static func longDay(_ date: String) -> String {
        guard let day = IsoDay.epochDay(date) else { return date }
        return "\(longWeekdays[IsoDay.mondayIndex(epochDay: day)]) \(dayOfMonth(date))"
    }

    private static func dayOfMonth(_ date: String) -> Int {
        Int(date.split(separator: "-").last ?? "") ?? 0
    }

    private static func unitText(_ unit: DistanceUnitChoice) -> String {
        switch unit {
        case .km: "km"
        case .mi: "mi"
        }
    }

    private static func spokenUnit(_ unit: DistanceUnitChoice) -> String {
        switch unit {
        case .km: "kilometers"
        case .mi: "miles"
        }
    }

    private static func clampedFraction(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return min(max(value, 0), 1)
    }
}
