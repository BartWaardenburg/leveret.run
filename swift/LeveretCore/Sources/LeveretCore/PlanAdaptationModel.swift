import Foundation

/// One changed week of an adaptation preview: the load budget, the long run and the week marks before and after.
public struct PlanWeekChange: Hashable, Sendable, Identifiable {
    public let weekNumber: Int
    public let startDate: String
    public let loadBefore: Double
    public let loadAfter: Double
    public let longRunBefore: Double
    public let longRunAfter: Double
    /// `true` when the adaptation marks the week as a B-race week.
    public let becomesBRace: Bool
    /// `true` when the adaptation marks the week as a deload week.
    public let becomesDeload: Bool

    public var id: Int { weekNumber }
    /// The signed change of the load budget.
    public var loadDelta: Double { loadAfter - loadBefore }
    /// The signed change of the long run in kilometers.
    public var longRunDelta: Double { longRunAfter - longRunBefore }
}

/// Applies a vacation, an illness, a missed week or a B-race to the weeks of a training block.
///
/// Each week that overlaps the adaptation keeps the share of its load that the runner can still do:
/// `1 - overlapDays / 7 * (1 - capacity)`. The long run of that week scales by the same factor.
/// The weeks after the adaptation return in steps, with the fixed factors of `returnFactors`.
/// A B-race also marks the week of the race.
public enum PlanAdaptationModel {
    /// The default capacity in percent for each kind.
    public static func defaultCapacityPct(_ kind: PlanAdaptationKind) -> Double {
        switch kind {
        case .vacation: 30
        case .illness: 40
        case .missedWeek: 0
        case .bRace: 85
        }
    }

    /// The default length in days for each kind.
    public static func defaultDays(_ kind: PlanAdaptationKind) -> Int {
        switch kind {
        case .vacation: 7
        case .illness: 5
        case .missedWeek: 7
        case .bRace: 1
        }
    }

    /// The load factors of the weeks after the last adapted week, nearest week first.
    public static func returnFactors(_ kind: PlanAdaptationKind) -> [Double] {
        switch kind {
        case .vacation: [0.85]
        case .illness: [0.7, 0.9]
        case .missedWeek: [0.85]
        case .bRace: [0.9]
        }
    }

    /// Returns the weeks of `weeks` with `adaptation` applied. Loads round to whole numbers, long runs to 0.1 km.
    public static func apply(_ adaptation: PlanAdaptation, to weeks: [PlanBlockWeek]) -> [PlanBlockWeek] {
        guard let start = IsoDay.epochDay(adaptation.startDate), let end = IsoDay.epochDay(adaptation.endDate), start <= end else {
            return weeks
        }
        let capacity = min(100, max(0, adaptation.capacityPct)) / 100
        let ordered = weeks.sorted { $0.startDate < $1.startDate }
        var lastAdaptedIndex: Int?
        var result: [PlanBlockWeek] = []
        for (index, week) in ordered.enumerated() {
            guard let weekStart = IsoDay.epochDay(week.startDate) else {
                result.append(week)
                continue
            }
            let overlap = max(0, min(end, weekStart + 6) - max(start, weekStart) + 1)
            guard overlap > 0 else {
                result.append(week)
                continue
            }
            lastAdaptedIndex = index
            let factor = 1 - Double(overlap) / 7 * (1 - capacity)
            var copy = scaled(week, by: factor)
            if adaptation.kind == .bRace, (weekStart...(weekStart + 6)).contains(start) { copy.isBRace = true }
            result.append(copy)
        }
        guard let last = lastAdaptedIndex else { return weeks }
        for (step, factor) in returnFactors(adaptation.kind).enumerated() {
            let index = last + 1 + step
            guard index < result.count else { break }
            result[index] = scaled(result[index], by: factor)
        }
        return result
    }

    /// Returns the weeks that differ between `before` and `after`, matched by week number.
    ///
    /// A week also counts as changed when only its B-race mark or its deload mark is new.
    public static func changes(before: [PlanBlockWeek], after: [PlanBlockWeek]) -> [PlanWeekChange] {
        let old = Dictionary(before.map { ($0.weekNumber, $0) }, uniquingKeysWith: { first, _ in first })
        return after.sorted { $0.weekNumber < $1.weekNumber }.compactMap { week in
            guard let previous = old[week.weekNumber] else { return nil }
            let becomesBRace = week.isBRace && !previous.isBRace
            let becomesDeload = week.isDeload && !previous.isDeload
            let valuesChanged = previous.loadBudget != week.loadBudget || previous.longRunKm != week.longRunKm
            guard valuesChanged || becomesBRace || becomesDeload else { return nil }
            return PlanWeekChange(
                weekNumber: week.weekNumber,
                startDate: week.startDate,
                loadBefore: previous.loadBudget,
                loadAfter: week.loadBudget,
                longRunBefore: previous.longRunKm,
                longRunAfter: week.longRunKm,
                becomesBRace: becomesBRace,
                becomesDeload: becomesDeload
            )
        }
    }

    /// Returns a signed number with a true minus sign, for example `+12`, `−130` or `0`.
    public static func signed(_ value: Double, digits: Int = 0) -> String {
        let text = RunFormat.fixed(abs(value), digits: digits)
        let zero = RunFormat.fixed(0, digits: digits)
        if text == zero { return zero }
        return (value < 0 ? "\u{2212}" : "+") + text
    }

    /// Returns the signed change between two values as the runner reads them.
    ///
    /// It rounds both values first, so the change always agrees with the two numbers next to it.
    public static func shownChange(from: Double, to: Double, digits: Int = 0) -> String {
        guard from.isFinite, to.isFinite else { return "-" }
        let scale = pow(10, Double(digits))
        return signed(((to * scale).rounded() - (from * scale).rounded()) / scale, digits: digits)
    }

    private static func scaled(_ week: PlanBlockWeek, by factor: Double) -> PlanBlockWeek {
        var copy = week
        copy.loadBudget = (week.loadBudget * factor).rounded()
        copy.longRunKm = (week.longRunKm * factor * 10).rounded() / 10
        return copy
    }
}
