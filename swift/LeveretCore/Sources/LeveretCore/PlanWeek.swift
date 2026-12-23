import Foundation

/// The state of one row of the plan week.
public enum PlanDayStatus: String, Codable, Hashable, Sendable {
    /// The workout has a recorded run, or the row is a recorded run without a workout.
    case done
    /// The workout is on today and is not done.
    case today
    /// The workout is on a day in the future.
    case planned
    /// The workout is on a day in the past and is not done.
    case missed
    /// The runner skipped the workout.
    case skipped
    /// The day has no workout and no run.
    case rest
}

/// A recorded run as the plan week counts it.
public struct RecordedRun: Hashable, Sendable {
    public let id: String
    /// The day of the run as `yyyy-MM-dd`.
    public let date: String
    public let km: Double
    /// The scheduled run of this run. It can be on a day that the phone does not hold.
    public let scheduledRunId: String?

    public init(id: String, date: String, km: Double, scheduledRunId: String? = nil) {
        self.id = id
        self.date = date
        self.km = km
        self.scheduledRunId = scheduledRunId
    }
}

/// One row of a day of the plan week.
public enum PlanEntry: Hashable, Sendable, Identifiable {
    /// A scheduled run, with the distance of its recorded run when it is done.
    case scheduled(ScheduledRun, doneKm: Double?)
    /// The recorded runs of a day that belong to no scheduled run.
    case open(date: String, runs: [RecordedRun])
    case rest(date: String)

    public var id: String {
        switch self {
        case let .scheduled(run, _): run.id
        case let .open(date, _): "open-\(date)"
        case let .rest(date): "rest-\(date)"
        }
    }

    public var run: ScheduledRun? {
        if case let .scheduled(run, _) = self { run } else { nil }
    }

    /// What a tap on the row opens.
    public enum Target: Hashable, Sendable {
        case workout(ScheduledRun)
        /// The reviews of the recorded runs, at least one.
        case reviews([RecordedRun])
        case catalogue
    }

    public var target: Target {
        switch self {
        case let .scheduled(run, _): .workout(run)
        case let .open(_, runs) where !runs.isEmpty: .reviews(runs)
        case .open, .rest: .catalogue
        }
    }

    /// The distance for the row: done, else planned. A skipped workout and an unknown distance give `nil`.
    public var km: Double? {
        switch self {
        case let .scheduled(run, doneKm):
            switch run.status {
            case .done: doneKm
            case .planned: run.totals.km
            case .skipped: nil
            }
        case let .open(_, runs): runs.reduce(0) { $0 + $1.km }
        case .rest: nil
        }
    }
}

/// One day of the plan week. A day can hold more than one scheduled run.
public struct PlanDay: Hashable, Sendable, Identifiable {
    /// The day as `yyyy-MM-dd`.
    public let date: String
    /// The rows of the day, at least one.
    public let entries: [PlanEntry]
    /// The kilometers of the recorded runs of the day.
    public let doneKm: Double
    /// The load of the recorded runs of the day, or `nil` while the load is not known.
    public let doneLoad: LoadValue?

    public var id: String { date }

    public init(date: String, entries: [PlanEntry], doneKm: Double = 0, doneLoad: LoadValue? = 0) {
        self.date = date
        self.entries = entries
        self.doneKm = doneKm
        self.doneLoad = doneLoad
    }

    public var runs: [ScheduledRun] { entries.compactMap(\.run) }
}

/// The totals of a plan week.
public struct PlanWeekSummary: Hashable, Sendable {
    /// The planned kilometers of the runs that are not skipped, or `nil` when the server knows none of them.
    public let plannedKm: Double?
    public let doneKm: Double
    /// The planned load of the runs that are not skipped, or `nil` when the server knows none of them.
    public let plannedLoad: Double?
    /// The load of the runs of the week, or `nil` while the load of a day is not known.
    public let doneLoad: LoadValue?
    /// The load budget of the week.
    public let loadBudget: Double

    /// The done share of the planned kilometers, from 0 to 1.
    public var kmProgress: Double { Self.fraction(doneKm, of: plannedKm) }
    /// The done share of the planned load, from 0 to 1.
    public var loadProgress: Double { doneLoad.map { Self.fraction($0.value, of: plannedLoad) } ?? 0 }
    /// `true` when the done load is over the budget.
    public var isOverBudget: Bool { doneLoad.map { loadBudget > 0 && $0.value > loadBudget } ?? false }

    private static func fraction(_ part: Double, of whole: Double?) -> Double {
        guard let whole else { return 0 }
        guard whole > 0 else { return part > 0 ? 1 : 0 }
        return min(1, max(0, part / whole))
    }
}

/// The scheduled runs of a range of days, as one read of the server gave them.
public struct ScheduledWindow: Codable, Hashable, Sendable {
    /// The number of weeks before and after the current week that the phone can show.
    ///
    /// The server gives 400 days in one read, and the window also holds the current week.
    public static let weeksFromToday = 50

    /// The first and the last day as `yyyy-MM-dd`.
    public let from: String
    public let to: String
    public private(set) var runs: [ScheduledRun]
    /// The last known copy of each run that the server could not read, also of a run outside the days of the window.
    /// `nil` without such a run.
    private var kept: [ScheduledRun]?

    public init(from: String, to: String, runs: [ScheduledRun]) {
        self.from = from
        self.to = to
        self.runs = Self.sorted(runs)
    }

    /// The window of `answer` for the days `from` to `to`, with the runs of `earlier` that the server could not read.
    ///
    /// The server names only the unreadable runs of these days. A run on another day stays until the server answers for
    /// its day without its name.
    public init(from: String, to: String, answer: ListAnswer<ScheduledRun>, after earlier: ScheduledWindow?) {
        let known = Dictionary((earlier?.kept ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let days = from...to
        let answered = Set(answer.items.map(\.id))
        let copies = known.merging((earlier?.runs ?? []).map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        let kept = copies.values.filter { run in
            answer.unreadableIds.contains(run.id) || (known[run.id] != nil && !answered.contains(run.id) && !days.contains(run.date))
        }
        self.init(from: from, to: to, runs: answer.items + kept.filter { days.contains($0.date) })
        self.kept = kept.isEmpty ? nil : Self.sorted(kept)
    }

    /// The last known copies of the runs that the server could not read.
    public var unreadable: [ScheduledRun] { kept ?? [] }

    /// Returns the range that holds the week of `shown` and the week of `today`, with one week on each side.
    public static func range(shown: String, today: String) -> (from: String, to: String)? {
        let mondays = [shown, today].compactMap { PlanWeek.dates(weekContaining: $0).first }
        guard mondays.count == 2, let first = mondays.min(), let last = mondays.max(),
              let from = IsoDay.adding(-7, to: first), let to = IsoDay.adding(13, to: last)
        else { return nil }
        return (from, to)
    }

    /// `true` when the window has every day of the week that holds `day`.
    public func covers(weekContaining day: String) -> Bool {
        let dates = PlanWeek.dates(weekContaining: day)
        guard let first = dates.first, let last = dates.last else { return false }
        return from <= first && last <= to
    }

    /// Puts the answer of a write in the window. A run that moved out of the range leaves the window.
    ///
    /// A run keeps its higher revision, because an answer can arrive after a read with a later change. With `sawRead`,
    /// the window comes from a read during the write. A deleted run in it can be a newer run, so it stays.
    public mutating func merge(_ updated: [ScheduledRun], deletedIds: Set<String> = [], sawRead: Bool = false) {
        let held = Dictionary(runs.map { ($0.id, $0.revision) }, uniquingKeysWith: max)
        let newer = updated.filter { $0.revision >= held[$0.id] ?? 0 }
        let replaced = Set(newer.map(\.id)).union(sawRead ? [] : deletedIds)
        // The server read these runs for its answer.
        kept?.removeAll { replaced.contains($0.id) }
        if kept?.isEmpty == true { kept = nil }
        runs = Self.sorted(runs.filter { !replaced.contains($0.id) } + newer.filter { (from...to).contains($0.date) })
    }

    /// Takes a deleted route from its runs, as the server does.
    public mutating func releaseRoute(_ routeId: String) {
        for index in runs.indices where runs[index].routeId == routeId {
            runs[index].routeId = nil
            runs[index].revision += 1
        }
    }

    /// The runs of `earlier` on the days of this window that this window does not have.
    public func runsLost(since earlier: ScheduledWindow?) -> Set<String> {
        let days = from...to
        return Set((earlier?.runs ?? []).filter { days.contains($0.date) }.map(\.id)).subtracting(runs.map(\.id))
    }

    private static func sorted(_ runs: [ScheduledRun]) -> [ScheduledRun] {
        runs.sorted { ($0.date, $0.id) < ($1.date, $1.id) }
    }
}

/// The volume and load of one day, for the 7-day bar.
public struct DayVolume: Codable, Hashable, Sendable, Identifiable {
    public let date: String
    public let km: Double
    /// The load of the day, or `nil` while the load is not known.
    public let load: LoadValue?

    public var id: String { date }

    public init(date: String, km: Double, load: LoadValue?) {
        self.date = date
        self.km = km
        self.load = load
    }
}

/// The rules of the plan week: dates, rows, status, totals and moves.
public enum PlanWeek {
    /// Returns the 7 dates from Monday to Sunday of the week that holds `day`, or an empty array for an invalid date.
    public static func dates(weekContaining day: String) -> [String] {
        guard let epoch = IsoDay.epochDay(day) else { return [] }
        let monday = epoch - IsoDay.mondayIndex(epochDay: epoch)
        return (0..<7).map { IsoDay.string(epochDay: monday + $0) }
    }

    /// Returns the days `dates` with their scheduled runs and their recorded runs.
    ///
    /// The distance of a done run comes from its recorded run, also when that run is on another day. A recorded run
    /// without a scheduled run gets its own row. `loads` is `nil` while the load of the runs is not known.
    public static func days(_ dates: [String], scheduled: [ScheduledRun], recorded: [RecordedRun], loads: [String: LoadValue]?) -> [PlanDay] {
        let recordedById = Dictionary(recorded.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let linked = Set(scheduled.compactMap(\.runId))
        let recordedByDate = Dictionary(grouping: recorded, by: \.date)
        let scheduledByDate = Dictionary(grouping: scheduled, by: \.date)
        return dates.map { date in
            var entries = (scheduledByDate[date] ?? []).map { run in
                PlanEntry.scheduled(run, doneKm: run.runId.flatMap { recordedById[$0]?.km })
            }
            let ofDay = recordedByDate[date] ?? []
            let open = ofDay.filter { $0.scheduledRunId == nil && !linked.contains($0.id) }
            if !open.isEmpty { entries.append(.open(date: date, runs: open)) }
            if entries.isEmpty { entries = [.rest(date: date)] }
            return PlanDay(date: date, entries: entries, doneKm: ofDay.reduce(0) { $0 + $1.km }, doneLoad: loads.map { $0[date] ?? 0 })
        }
    }

    /// Returns the status of `entry` on the date `today`.
    public static func status(of entry: PlanEntry, today: String) -> PlanDayStatus {
        switch entry {
        case .open: return .done
        case .rest: return .rest
        case let .scheduled(run, _):
            switch run.status {
            case .done: return .done
            case .skipped: return .skipped
            case .planned: return run.date == today ? .today : run.date < today ? .missed : .planned
            }
        }
    }

    /// Returns the totals of `days`. A skipped run adds no planned kilometers and no planned load.
    public static func summary(_ days: [PlanDay], loadBudget: Double) -> PlanWeekSummary {
        let active = days.flatMap(\.runs).filter { $0.status != .skipped }
        return PlanWeekSummary(
            plannedKm: known(active.map(\.totals.km)),
            doneKm: days.reduce(0) { $0 + $1.doneKm },
            plannedLoad: known(active.map(\.totals.load)),
            doneLoad: total(days.map(\.doneLoad)),
            loadBudget: loadBudget
        )
    }

    /// Returns the planned run of `date` that trades places with `run`, or `nil` when `run` can move there alone.
    public static func swapTarget(for run: ScheduledRun, on date: String, in runs: [ScheduledRun]) -> ScheduledRun? {
        runs.first { $0.date == date && $0.id != run.id && $0.status == .planned }
    }

    /// Returns the writes that move `run` to `date`. The status and the route stay with each run.
    ///
    /// A planned run on `date` goes to the old day of `run`. A done run cannot move, so it gives no write.
    public static func move(_ run: ScheduledRun, to date: String, in runs: [ScheduledRun]) -> [ScheduledRunOperation] {
        guard date != run.date, IsoDay.epochDay(date) != nil, let moved = run.write({ $0.date = date }) else { return [] }
        let swapped = swapTarget(for: run, on: date, in: runs)?.write { $0.date = run.date }
        return [moved] + (swapped.map { [$0] } ?? [])
    }

    /// Returns the write that links the recorded run of `day` to its workout, or `nil` when the pair is not clear.
    ///
    /// The pair is clear when the day has one recorded run without a plan and one workout that is not done.
    public static func link(in day: PlanDay) -> ScheduledRunOperation? {
        let open = day.entries.flatMap { entry -> [RecordedRun] in if case let .open(_, runs) = entry { runs } else { [] } }
        let planned = day.runs.filter { $0.status != .done }
        guard open.count == 1, planned.count == 1 else { return nil }
        return planned[0].write { write in
            write.isSkipped = false
            write.linkedRunId = open[0].id
        }
    }

    /// Returns the planned runs from `today`, oldest first.
    ///
    /// Only the status from the server makes a planned run done. A recorded run without a link hides nothing.
    public static func upcoming(_ runs: [ScheduledRun], today: String) -> [ScheduledRun] {
        runs.filter { $0.status == .planned && $0.date >= today }.sorted { ($0.date, $0.id) < ($1.date, $1.id) }
    }

    /// Returns the volume of the `count` days that end on `endDate`, oldest first.
    ///
    /// The kilometers and the load of entries on the same day add up. Days without entries have zero volume.
    /// `loadIsKnown` is `false` while the load of the runs is not known. Then no day has a load.
    public static func dailyVolume(_ entries: [DayVolume], endingOn endDate: String, count: Int = 7, loadIsKnown: Bool = true) -> [DayVolume] {
        guard let end = IsoDay.epochDay(endDate), count > 0 else { return [] }
        var km: [String: Double] = [:]
        var load: [String: LoadValue] = [:]
        for entry in entries {
            km[entry.date, default: 0] += entry.km
            load[entry.date] = (load[entry.date] ?? 0) + (entry.load ?? 0)
        }
        return (0..<count).map { offset in
            let date = IsoDay.string(epochDay: end - (count - 1) + offset)
            return DayVolume(date: date, km: km[date] ?? 0, load: loadIsKnown ? load[date] ?? 0 : nil)
        }
    }

    /// Returns the sum of `loads`, or `nil` when one load is not known.
    public static func total(_ loads: [LoadValue?]) -> LoadValue? {
        loads.reduce(LoadValue(0)) { sum, load in sum.flatMap { sum in load.map { sum + $0 } } }
    }

    /// Returns the sum of the values that are known, or `nil` when there are values and none is known.
    private static func known(_ values: [Double?]) -> Double? {
        let present = values.compactMap { $0 }
        return present.isEmpty && !values.isEmpty ? nil : present.reduce(0, +)
    }
}
