import Foundation

/// The state of one day of the plan week.
public enum PlanDayStatus: String, Codable, Hashable, Sendable {
    /// A run on this day is done.
    case done
    /// The day is today and has a workout that is not done.
    case today
    /// The day is in the future and has a workout.
    case planned
    /// The day is in the past and its workout is not done.
    case missed
    /// The runner skipped the workout of this day.
    case skipped
    /// The day has no workout and no run.
    case rest
}

/// One day of the plan week: the planned workout and the runs of the day.
public struct PlanDay: Codable, Hashable, Sendable, Identifiable {
    /// The day as `yyyy-MM-dd`.
    public var date: String
    /// The name of the planned workout, or `nil` for a rest day.
    public var title: String?
    public var family: RecordingFamily?
    public var steps: [PreparedStep]
    /// The identifier of the prepared run on the server, or `nil` for a workout that only the phone holds.
    public var preparedRunId: String?
    public var plannedKm: Double
    public var plannedLoad: Double
    public var doneKm: Double
    /// The load of the runs of the day, or `nil` while the load is not known.
    public var doneLoad: Double?
    public var skipped: Bool

    public var id: String { date }

    public init(
        date: String,
        title: String? = nil,
        family: RecordingFamily? = nil,
        steps: [PreparedStep] = [],
        preparedRunId: String? = nil,
        plannedKm: Double = 0,
        plannedLoad: Double = 0,
        doneKm: Double = 0,
        doneLoad: Double? = 0,
        skipped: Bool = false
    ) {
        self.date = date
        self.title = title
        self.family = family
        self.steps = steps
        self.preparedRunId = preparedRunId
        self.plannedKm = plannedKm
        self.plannedLoad = plannedLoad
        self.doneKm = doneKm
        self.doneLoad = doneLoad
        self.skipped = skipped
    }

    /// `true` when the day has a planned workout.
    public var hasWorkout: Bool { title != nil }
}

/// The totals of a plan week.
public struct PlanWeekSummary: Hashable, Sendable {
    /// The planned kilometers of the days that are not skipped.
    public let plannedKm: Double
    public let doneKm: Double
    public let plannedLoad: Double
    /// The load of the runs of the week, or `nil` while the load of a day is not known.
    public let doneLoad: Double?
    /// The load budget of the week.
    public let loadBudget: Double

    /// The done share of the planned kilometers, from 0 to 1.
    public var kmProgress: Double { Self.fraction(doneKm, of: plannedKm) }
    /// The done share of the planned load, from 0 to 1.
    public var loadProgress: Double { doneLoad.map { Self.fraction($0, of: plannedLoad) } ?? 0 }
    /// `true` when the done load is over the budget.
    public var isOverBudget: Bool { doneLoad.map { loadBudget > 0 && $0 > loadBudget } ?? false }

    private static func fraction(_ part: Double, of whole: Double) -> Double {
        guard whole > 0 else { return part > 0 ? 1 : 0 }
        return min(1, max(0, part / whole))
    }
}

/// The volume and load of one day, for the 7-day bar.
public struct DayVolume: Codable, Hashable, Sendable, Identifiable {
    public let date: String
    public let km: Double
    /// The load of the day, or `nil` while the load is not known.
    public let load: Double?

    public var id: String { date }

    public init(date: String, km: Double, load: Double?) {
        self.date = date
        self.km = km
        self.load = load
    }
}

/// The rules of the plan week: dates, day status, totals and edits.
public enum PlanWeek {
    /// Returns the 7 dates from Monday to Sunday of the week that holds `day`, or an empty array for an invalid date.
    public static func dates(weekContaining day: String) -> [String] {
        guard let epoch = IsoDay.epochDay(day) else { return [] }
        let monday = epoch - IsoDay.mondayIndex(epochDay: epoch)
        return (0..<7).map { IsoDay.string(epochDay: monday + $0) }
    }

    /// Returns the status of `day` on the date `today`.
    public static func status(of day: PlanDay, today: String) -> PlanDayStatus {
        if day.doneKm > 0 { return .done }
        if day.skipped { return .skipped }
        guard day.hasWorkout else { return .rest }
        if day.date == today { return .today }
        return day.date < today ? .missed : .planned
    }

    /// Returns the totals of `days`. A skipped day adds no planned kilometers and no planned load.
    public static func summary(_ days: [PlanDay], loadBudget: Double) -> PlanWeekSummary {
        let active = days.filter { !$0.skipped }
        return PlanWeekSummary(
            plannedKm: active.reduce(0) { $0 + $1.plannedKm },
            doneKm: days.reduce(0) { $0 + $1.doneKm },
            plannedLoad: active.reduce(0) { $0 + $1.plannedLoad },
            doneLoad: total(days.map(\.doneLoad)),
            loadBudget: loadBudget
        )
    }

    /// Swaps the planned workouts of the days `from` and `to`. The dates and the done runs stay on their days.
    ///
    /// Returns `days` without a change when a date is not in the week.
    public static func move(_ days: [PlanDay], from: String, to: String) -> [PlanDay] {
        guard let source = days.firstIndex(where: { $0.date == from }),
              let target = days.firstIndex(where: { $0.date == to }),
              source != target
        else { return days }
        var result = days
        let moving = days[source]
        let resting = days[target]
        result[target] = withWorkout(of: moving, on: resting)
        result[source] = withWorkout(of: resting, on: moving)
        return result
    }

    /// Sets or clears the skip mark of the day `date`.
    public static func setSkipped(_ skipped: Bool, date: String, in days: [PlanDay]) -> [PlanDay] {
        days.map { day in
            guard day.date == date else { return day }
            var copy = day
            copy.skipped = skipped
            return copy
        }
    }

    /// Returns the volume of the `count` days that end on `endDate`, oldest first.
    ///
    /// The kilometers and the load of entries on the same day add up. Days without entries have zero volume.
    /// `loadIsKnown` is `false` while the load of the runs is not known. Then no day has a load.
    public static func dailyVolume(_ entries: [DayVolume], endingOn endDate: String, count: Int = 7, loadIsKnown: Bool = true) -> [DayVolume] {
        guard let end = IsoDay.epochDay(endDate), count > 0 else { return [] }
        var km: [String: Double] = [:]
        var load: [String: Double] = [:]
        for entry in entries {
            km[entry.date, default: 0] += entry.km
            load[entry.date, default: 0] += entry.load ?? 0
        }
        return (0..<count).map { offset in
            let date = IsoDay.string(epochDay: end - (count - 1) + offset)
            return DayVolume(date: date, km: km[date] ?? 0, load: loadIsKnown ? load[date] ?? 0 : nil)
        }
    }

    /// Returns the sum of `loads`, or `nil` when one load is not known.
    public static func total(_ loads: [Double?]) -> Double? {
        loads.reduce(0) { sum, load in sum.flatMap { sum in load.map { sum + $0 } } }
    }

    private static func withWorkout(of source: PlanDay, on target: PlanDay) -> PlanDay {
        var copy = target
        copy.title = source.title
        copy.family = source.family
        copy.steps = source.steps
        copy.preparedRunId = source.preparedRunId
        copy.plannedKm = source.plannedKm
        copy.plannedLoad = source.plannedLoad
        copy.skipped = source.skipped
        return copy
    }
}
