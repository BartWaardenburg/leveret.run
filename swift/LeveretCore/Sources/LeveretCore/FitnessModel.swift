import Foundation

/// Fitness and fatigue as exponential averages of the daily load, with the rules of
/// `packages/models/src/Fitness.ts` (docs/architecture/decisions/0010-models.md).
///
/// The phone uses this model to carry the series of the API to today: each day after the newest point is a rest day.
public enum FitnessModel {
    /// The time constant of fitness, in days.
    public static let fitnessDays: Double = 42
    /// The time constant of fatigue, in days.
    public static let fatigueDays: Double = 7

    /// One day of the series.
    public struct Day: Hashable, Sendable {
        /// The day as `yyyy-MM-dd` text.
        public var date: String
        public var load: Double
        public var fitness: Double
        public var fatigue: Double
        /// Fitness minus fatigue.
        public var form: Double

        public init(date: String, load: Double, fitness: Double, fatigue: Double, form: Double) {
            self.date = date
            self.load = load
            self.fitness = fitness
            self.fatigue = fatigue
            self.form = form
        }
    }

    /// The part of yesterday's average that stays after one day, for a time constant in days.
    public static func decayFactor(days: Double) -> Double {
        guard days.isFinite, days > 0 else { return 0 }
        return exp(-1 / days)
    }

    /// The average after one day with the load of that day.
    public static func nextAverage(_ previous: Double, load: Double, days: Double) -> Double {
        let safePrevious = previous.isFinite ? previous : 0
        let safeLoad = load.isFinite && load >= 0 ? load : 0
        let factor = decayFactor(days: days)
        return safePrevious * factor + safeLoad * (1 - factor)
    }

    /// Returns the series of the daily loads from the first load to `today`, from zero fitness and fatigue.
    ///
    /// Loads on the same day add up. A day without a load is a rest day with load 0. An invalid date is left out.
    public static func series(loads: [(date: String, load: Double)], through today: String) -> [Day] {
        var byDay: [Int: Double] = [:]
        for entry in loads {
            guard let day = IsoDay.epochDay(entry.date) else { continue }
            byDay[day, default: 0] += entry.load.isFinite && entry.load >= 0 ? entry.load : 0
        }
        guard let first = byDay.keys.min(), let last = byDay.keys.max() else { return [] }
        var fitness = 0.0
        var fatigue = 0.0
        let series = (first...last).map { day in
            let load = byDay[day] ?? 0
            fitness = nextAverage(fitness, load: load, days: fitnessDays)
            fatigue = nextAverage(fatigue, load: load, days: fatigueDays)
            return Day(date: IsoDay.string(epochDay: day), load: load, fitness: fitness, fatigue: fatigue, form: fitness - fatigue)
        }
        return extended(series, through: today)
    }

    /// Returns `series` with one rest day of load 0 for each day after its newest day up to and with `today`.
    ///
    /// A series that already reaches `today`, an empty series, and an invalid date stay as they are.
    public static func extended(_ series: [Day], through today: String) -> [Day] {
        guard let last = series.last, let lastDay = IsoDay.epochDay(last.date), let todayDay = IsoDay.epochDay(today),
              todayDay > lastDay
        else { return series }
        var fitness = last.fitness
        var fatigue = last.fatigue
        let rest = (lastDay + 1...todayDay).map { day in
            fitness = nextAverage(fitness, load: 0, days: fitnessDays)
            fatigue = nextAverage(fatigue, load: 0, days: fatigueDays)
            return Day(date: IsoDay.string(epochDay: day), load: 0, fitness: fitness, fatigue: fatigue, form: fitness - fatigue)
        }
        return series + rest
    }

    /// Returns `series` after a change of the load of some days, for example after a trim of a run.
    ///
    /// `loadChanges` holds the change of the load for each day. Fitness and fatigue are linear in the load, so the
    /// change of a day fades over the later days and the earlier days stay as they are.
    public static func adjusted(_ series: [Day], loadChanges: [String: Double]) -> [Day] {
        var fitnessChange = 0.0
        var fatigueChange = 0.0
        return series.map { day in
            let change = loadChanges[day.date].map { $0.isFinite ? max($0, -day.load) : 0 } ?? 0
            fitnessChange = fitnessChange * decayFactor(days: fitnessDays) + change * (1 - decayFactor(days: fitnessDays))
            fatigueChange = fatigueChange * decayFactor(days: fatigueDays) + change * (1 - decayFactor(days: fatigueDays))
            var adjusted = day
            adjusted.load += change
            adjusted.fitness += fitnessChange
            adjusted.fatigue += fatigueChange
            adjusted.form = adjusted.fitness - adjusted.fatigue
            return adjusted
        }
    }

    /// Returns the change of fitness from `days` days before the newest day to the newest day.
    ///
    /// Returns `nil` when the series has no day exactly `days` days before its newest day,
    /// so the phone does not show a change over a shorter history.
    public static func fitnessChange(_ series: [Day], overDays days: Int) -> Double? {
        guard let last = series.last, let lastDay = IsoDay.epochDay(last.date) else { return nil }
        let startDate = IsoDay.string(epochDay: lastDay - days)
        guard let start = series.last(where: { $0.date == startDate }) else { return nil }
        return last.fitness - start.fitness
    }
}
