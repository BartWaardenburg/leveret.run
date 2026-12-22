import Foundation
import LeveretCore

/// The prediction, the plan generation and the suggestions of the demo, which has no server.
enum DemoPlan {
    /// The share of the critical power that a runner holds over each standard distance.
    private static let shares: [(meters: Double, share: Double)] = [(5000, 1.038), (10_000, 1), (RaceGoal.halfMarathonMeters, 0.946), (42_195, 0.899)]
    /// The width of the range on each side of the prediction.
    private static let rangeShare = 0.04
    /// The workouts of a full week, by the day of the week from Monday.
    private static let pattern: [(day: Int, template: String)] = [(1, "reps-5x3"), (2, "easy-45"), (3, "steady-3x10"), (5, "easy-60"), (6, "long-18")]

    /// The prediction with one point for each entry of `history`, oldest first. A manual critical power goes before the fitted one.
    static func prediction(
        cp fittedCp: Double, manualCp: Double?, goalRace: GoalRace?, history: [(date: String, runId: String, cp: Double)]
    ) -> PredictionDocument {
        let cp = manualCp ?? fittedCp
        let goalM = goalRace.map { $0.distanceKm * 1000 }
        let goal = goalM.flatMap { race(meters: $0, cp: cp) }
        let target = goalRace.flatMap { race -> PredictionTarget? in
            guard let goal else { return nil }
            let seconds = race.targetSeconds
            let required = cp * goal.seconds / seconds
            return PredictionTarget(
                targetSeconds: seconds, requiredCpWatts: required, gapWatts: required - cp, insideRange: (goal.lowSeconds...goal.highSeconds).contains(seconds)
            )
        }
        return PredictionDocument(
            cpWatts: cp, cpSource: manualCp == nil ? .fitted : .manual, goalRace: goalRace, goal: goal, target: target, standard: shares.compactMap { race(meters: $0.meters, cp: cp) },
            history: history.compactMap { entry in
                race(meters: goalM ?? RaceGoal.halfMarathonMeters, cp: entry.cp).map {
                    PredictionPoint(date: entry.date, distanceM: $0.distanceM, seconds: $0.seconds, lowSeconds: $0.lowSeconds, highSeconds: $0.highSeconds, runId: entry.runId)
                }
            }
        )
    }

    private static func race(meters: Double, cp: Double) -> RacePrediction? {
        guard let share = shares.first(where: { abs($0.meters - meters) < 1 })?.share else { return nil }
        let seconds = meters / (cp * share * DemoSeed.metersPerSecondPerWatt)
        return RacePrediction(
            distanceM: meters, seconds: seconds, lowSeconds: seconds * (1 - rangeShare), highSeconds: seconds * (1 + rangeShare), powerWatts: cp * share,
            riegelSeconds: seconds * 1.021, danielsSeconds: seconds * 1.017
        )
    }

    /// The workouts for a day without a run.
    static func suggestions(library: WorkoutLibrary, today: String) -> TodaySuggestions {
        TodaySuggestions(date: today, candidates: ["steady-3x10", "easy-45", "easy-60"].compactMap { id in
            library.templates.first { $0.id == id }.map {
                WorkoutCandidate(
                    source: .template(templateId: $0.id, values: $0.defaults), workout: $0.defaultWorkout, steps: $0.defaultSteps, totals: $0.defaultTotals
                )
            }
        })
    }

    /// Fills each week of the block that has no run, and keeps the other weeks. `nil` without a goal race.
    static func preview(plan: TrainingPlan, scheduled: [ScheduledRun], library: WorkoutLibrary, today: String) -> GeneratedPlan? {
        guard let race = plan.goalRace else { return nil }
        var next = plan
        next.generation = PlanGeneration(stale: false)
        var weeks: [PlanWeekDiff] = []
        var added: [PlanRun] = []
        for index in next.blockWeeks.indices {
            let week = next.blockWeeks[index]
            let days = PlanWeek.dates(weekContaining: week.startDate)
            guard let last = days.last, last >= today else { continue }
            let present = scheduled.filter { days.contains($0.date) && $0.status != .skipped }
            let new = present.isEmpty ? pattern.compactMap { slot -> (run: PlanRun, totals: PlannedTotals, isLong: Bool)? in
                guard let template = library.templates.first(where: { $0.id == slot.template }), days[slot.day] < race.date else { return nil }
                return (
                    PlanRun(id: "demo-build-\(days[slot.day])", date: days[slot.day], name: template.name), template.defaultTotals, template.family == .long
                )
            } : []
            let load = present.reduce(0) { $0 + ($1.totals.load ?? 0) }
            let longKm = present.filter { $0.family == .long }.compactMap(\.totals.km).max() ?? 0
            let nextLoad = load + new.reduce(0) { $0 + ($1.totals.load ?? 0) }
            next.blockWeeks[index].loadBudget = nextLoad
            weeks.append(PlanWeekDiff(
                weekStart: week.startDate, phase: week.phase, loadBefore: load, loadAfter: nextLoad, longKmBefore: longKm,
                longKmAfter: max(longKm, new.filter(\.isLong).compactMap(\.totals.km).max() ?? 0), runsBefore: present.count, runsAfter: present.count + new.count,
                kept: present.count, fitnessRise: (nextLoad / 7 - 45) * 0.15
            ))
            added += new.map(\.run)
        }
        return GeneratedPlan(applied: false, applyToken: "demo", weeks: weeks, added: added, plan: next)
    }

    /// The scheduled runs that a preview adds.
    static func runs(of preview: GeneratedPlan, library: WorkoutLibrary) -> [ScheduledRun] {
        preview.added.compactMap { run in
            library.templates.first { $0.name == run.name }.map {
                ScheduledRun(
                    id: run.id, date: run.date, source: .template(templateId: $0.id, values: $0.defaults), workout: $0.defaultWorkout,
                    steps: $0.defaultSteps, totals: $0.defaultTotals, origin: .plan, locked: false
                )
            }
        }
    }
}
