import Foundation
import LeveretCore

/// The goal race that a form holds: the typed fields, the goal when the form opened, and the plan that a save starts from.
///
/// A refresh behind the form can bring a newer plan. The form keeps its own plan, so the server refuses a save that
/// would replace a goal that the runner did not see.
struct GoalEdit: Equatable, Sendable {
    var entry: GoalEntry
    /// The fields when the form opened.
    private let openedEntry: GoalEntry
    /// The goal race when the form opened.
    let opened: GoalRace?
    /// The plan that a save starts from, or `nil` without a plan.
    private(set) var base: TrainingPlan?

    /// The form for the goal of `plan`. A new goal starts on the Sunday that is 12 weeks after this week.
    init(plan: TrainingPlan?, today: String, unit: DistanceUnitChoice) {
        base = plan
        opened = plan?.goalRace
        let monday = PlanWeek.dates(weekContaining: today).first ?? today
        openedEntry = opened.map { GoalEntry($0, unit: unit) } ?? GoalEntry(date: IsoDay.adding(12 * 7 + 6, to: monday) ?? today)
        entry = openedEntry
    }

    var isChanged: Bool { entry != openedEntry }

    /// The goal race of the fields, or `nil` while a field is not valid.
    func race(today: String, unit: DistanceUnitChoice) -> GoalRace? { entry.race(changing: opened, today: today, unit: unit) }

    /// Continues after a conflict: the runner sees `newer`, so the next save starts from it.
    mutating func `continue`(from newer: TrainingPlan?) { base = newer }

    /// The typed goal next to the goal of the newer plan. A field that is not valid shows its text. For a delete, the
    /// runner has no goal.
    func conflictRows(unit: DistanceUnitChoice, deletes: Bool = false) -> [ConflictSection.Row] {
        let newer = base?.goalRace
        guard !deletes else {
            return [
                .init(name: "Race", mine: "No goal", newer: newer?.name ?? "No goal", isText: true),
                .init(name: "Race date", mine: "-", newer: newer.map { DayText.short($0.date) } ?? "-"),
                .init(name: "Distance \(unit.symbol)", mine: "-", newer: newer.map { unit.number(km: $0.distanceKm) } ?? "-"),
                .init(name: "Target time", mine: "-", newer: newer.map { RunFormat.duration(seconds: $0.targetSeconds) } ?? "-"),
            ]
        }
        let meters = entry.meters(unit: unit)
        let name = entry.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = entry.distance == .other ? meters.map { unit.text(meters: $0) } : entry.distance.title
        return [
            .init(name: "Race", mine: name.isEmpty ? fallback ?? "-" : name, newer: newer?.name ?? "No goal", isText: true),
            .init(name: "Race date", mine: DayText.short(entry.date), newer: newer.map { DayText.short($0.date) } ?? "-"),
            .init(
                name: "Distance \(unit.symbol)", mine: meters.map { unit.number(km: $0 / 1000) } ?? Self.typed(entry.length),
                newer: newer.map { unit.number(km: $0.distanceKm) } ?? "-"
            ),
            .init(
                name: "Target time", mine: entry.seconds(unit: unit).map { RunFormat.duration(seconds: Double($0)) } ?? Self.typed(entry.time),
                newer: newer.map { RunFormat.duration(seconds: $0.targetSeconds) } ?? "-"
            ),
        ]
    }

    private static func typed(_ text: String) -> String { text.trimmingCharacters(in: .whitespaces).isEmpty ? "-" : text }
}
