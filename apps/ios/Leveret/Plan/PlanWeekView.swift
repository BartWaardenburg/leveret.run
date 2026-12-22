import LeveretCore
import SwiftUI

/// The Plan tab: the 7 days of this week with their state, the weekly totals, and the routes.
struct PlanWeekView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var catalogueDate: String?
    @State private var moving: PlanDay?
    @State private var planning: PlannedRun?
    @State private var adapting = false

    var body: some View {
        let week = model.planWeek
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                WeekSummaryCard(summary: model.weekSummary, title: weekTitle)
                if let week = model.blockWeek(containing: model.today) {
                    BlockWeekCard(week: week, total: model.trainingPlan?.blockWeeks.count ?? 0, onAdapt: { adapting = true })
                }
                VStack(spacing: 0) {
                    ForEach(Array(week.enumerated()), id: \.element.id) { index, day in
                        PlanDayRow(day: day, status: PlanWeek.status(of: day, today: model.today))
                            .contentShape(Rectangle())
                            .onTapGesture { open(day) }
                            .contextMenu { actions(for: day) }
                        if index < week.count - 1 {
                            Divider().overlay(Tokens.Colour.line).padding(.leading, 64)
                        }
                    }
                }
                .leveretCard(padding: 0)
                RoutesCard()
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .refreshable { await model.refresh() }
        .navigationTitle("Plan")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { adapting = true } label: {
                    Image(systemName: "calendar.badge.exclamationmark")
                }
                .accessibilityLabel("Adapt plan")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    catalogueDate = model.planWeek.first { $0.date >= model.today && !$0.hasWorkout }?.date ?? model.today
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("Add a workout")
            }
        }
        .sheet(item: Binding(get: { catalogueDate.map(DateBox.init) }, set: { catalogueDate = $0?.id })) { box in
            WorkoutCatalogueSheet(date: box.id)
        }
        .sheet(item: $moving) { day in
            MoveDaySheet(day: day)
        }
        .sheet(item: $planning) { run in
            PlanAndSendSheet(run: run)
        }
        .sheet(isPresented: $adapting) { AdaptPlanSheet() }
        .navigationDestination(for: RouteRecord.self) { route in
            RouteDetailView(routeId: route.id)
        }
    }

    @ViewBuilder
    private func actions(for day: PlanDay) -> some View {
        if day.hasWorkout {
            Button("Move", systemImage: "arrow.up.arrow.down") { moving = day }
            if day.skipped {
                Button("Restore", systemImage: "arrow.uturn.backward") { model.setSkipped(false, date: day.date) }
            } else {
                Button("Skip", systemImage: "forward") { model.setSkipped(true, date: day.date) }
            }
        }
        Button("Pick workout", systemImage: "square.grid.2x2") { catalogueDate = day.date }
    }

    /// The name of this week, for example `Week 51 (14 to 20 Dec)`.
    private var weekTitle: String {
        IsoDay.epochDay(model.today).map { WeekLabel.full(weekStart: WeekLabel.weekStart(epochDay: $0)) } ?? "This week"
    }

    private func open(_ day: PlanDay) {
        if let run = model.planEntries.first(where: { $0.date == day.date }) {
            planning = run
        } else {
            catalogueDate = day.date
        }
    }
}

/// An identifiable day for a sheet.
private struct DateBox: Identifiable {
    let id: String
}

/// The week of the training block: the phase, the load budget and the long run, with the adapt action.
private struct BlockWeekCard: View {
    let week: PlanBlockWeek
    let total: Int
    let onAdapt: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center) {
                    SectionTitle(title: title)
                    adaptPill
                }
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(title: title)
                    adaptPill
                }
            }
            AdaptiveRow {
                Readout(value: RunFormat.whole(week.loadBudget), label: "Load budget")
                Readout(value: model.units.number(km: week.longRunKm), unit: model.units.symbol, label: "Long run")
                Spacer(minLength: 0)
            }
        }
        .leveretCard()
    }

    private var adaptPill: some View {
        GlassPill("Adapt", systemImage: "calendar.badge.exclamationmark", action: onAdapt).fixedSize()
    }

    private var title: String {
        let base = "Week \(week.weekNumber) of \(total), \(week.phase.title)"
        if week.isBRace { return base + ", B-race" }
        if week.isDeload { return base + ", deload" }
        return base
    }
}

/// The done and planned kilometers and load of the week. The load bar changes colour above the budget.
private struct WeekSummaryCard: View {
    let summary: PlanWeekSummary
    let title: String

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: title)
            CompareGrid {
                CompareHeader(name: "Measure", columns: Self.columns)
                row(model.units.columnName, done: model.units.value(km: summary.doneKm), planned: model.units.value(km: summary.plannedKm), digits: 1)
                row("Load", done: summary.doneLoad, planned: summary.plannedLoad, digits: 0)
            }
            VStack(spacing: 6) {
                HairlineBar(fraction: summary.kmProgress, colour: Tokens.Colour.olive)
                HairlineBar(fraction: summary.loadProgress, colour: summary.isOverBudget ? Tokens.Colour.deepHeather : Tokens.Colour.ochre)
            }
        }
        .leveretCard()
    }

    private static let columns = ["Done", "Planned", "Gap"]

    /// One measure of the week. The gap is the part of the plan that is left, and it is negative above the plan.
    /// A done value of `nil` is not known yet.
    private func row(_ name: String, done: Double?, planned: Double, digits: Int) -> CompareRow {
        let gap = done.map { PlanAdaptationModel.shownChange(from: $0, to: planned, digits: digits) } ?? "-"
        return CompareRow(
            name: name,
            columns: Self.columns,
            values: [
                done.map { RunFormat.fixed($0, digits: digits) } ?? "-",
                RunFormat.fixed(planned, digits: digits),
                gap.hasPrefix("+") ? String(gap.dropFirst()) : gap,
            ],
            strongColumn: 0
        )
    }
}

/// One day: weekday, status dot, workout and planned kilometers in a tabular column.
private struct PlanDayRow: View {
    let day: PlanDay
    let status: PlanDayStatus

    @Environment(LeveretPhoneModel.self) private var model
    @ScaledMetric(relativeTo: .body) private var dayWidth: CGFloat = 36
    @ScaledMetric(relativeTo: .body) private var kmWidth: CGFloat = 56
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text("\(weekday) \(dayNumber)")
                            .scaledFont(16, weight: .semibold)
                            .foregroundStyle(status == .today ? Tokens.Colour.deepOlive : Tokens.Colour.ink)
                        StatusDot(status: status)
                    }
                    workout
                    if distanceText != "-" {
                        Text("\(distanceText) \(model.units.symbol)")
                            .scaledFont(16, weight: .medium)
                            .foregroundStyle(Tokens.Colour.ink)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .center, spacing: 12) {
                    VStack(spacing: 0) {
                        Text(weekday)
                            .scaledFont(13, weight: .medium)
                            .foregroundStyle(Tokens.Colour.muted)
                        Text(dayNumber)
                            .scaledFont(18, weight: .semibold)
                            .foregroundStyle(status == .today ? Tokens.Colour.deepOlive : Tokens.Colour.ink)
                    }
                    .frame(width: dayWidth)
                    StatusDot(status: status)
                    workout
                    Spacer(minLength: 8)
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(distanceText)
                            .scaledFont(16, weight: .medium)
                            .foregroundStyle(Tokens.Colour.ink)
                        Text(day.doneKm > 0 || day.hasWorkout ? model.units.symbol : " ")
                            .scaledFont(11)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    .frame(width: kmWidth, alignment: .trailing)
                }
            }
        }
        .padding(.horizontal, PhoneLayout.cardPadding)
        .padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }

    private var weekday: String {
        IsoDay.epochDay(day.date).map(DayText.weekday) ?? ""
    }

    private var dayNumber: String {
        day.date.suffix(2).replacingOccurrences(of: "^0", with: "", options: .regularExpression)
    }

    /// The workout name, its state and its strip.
    private var workout: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(day.title ?? (day.doneKm > 0 ? "Open run" : "Rest"))
                .scaledFont(16, weight: day.hasWorkout ? .semibold : .regular)
                .foregroundStyle(day.hasWorkout ? Tokens.Colour.ink : Tokens.Colour.muted)
                .strikethrough(day.skipped, color: Tokens.Colour.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let state = status.title, day.hasWorkout || status == .done {
                Text(state)
                    .scaledFont(13)
                    .foregroundStyle(status == .missed ? Tokens.Colour.deepHeather : Tokens.Colour.muted)
            }
            if !day.steps.isEmpty {
                WorkoutStrip(steps: day.steps, height: 10)
                    .opacity(day.skipped ? 0.35 : 1)
            }
        }
    }

    private var distanceText: String {
        if day.doneKm > 0 { return model.units.number(km: day.doneKm) }
        if day.hasWorkout, !day.skipped { return model.units.number(km: day.plannedKm) }
        return "-"
    }
}

/// The saved routes, with a link to each route.
private struct RoutesCard: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                SectionTitle(title: "Routes", trailing: "\(model.routes.count)")
                NavigationLink {
                    OfflineMapsView()
                } label: {
                    Image(systemName: "arrow.down.circle")
                        .scaledFont(17)
                        .foregroundStyle(Tokens.Colour.olive)
                        .frame(width: PhoneLayout.touchTarget, height: PhoneLayout.touchTarget)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Offline routes")
            }
            ForEach(model.routes) { route in
                NavigationLink(value: route) {
                    AdaptiveRow(spacing: 12) {
                        RouteMap(points: route.points).frame(width: 64, height: 48)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(route.name)
                                .scaledFont(16, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(route.shape.title)
                                .scaledFont(13)
                                .foregroundStyle(Tokens.Colour.muted)
                        }
                        Spacer(minLength: 0)
                        Text(model.units.text(meters: route.distanceM))
                            .scaledFont(15, weight: .medium)
                            .foregroundStyle(Tokens.Colour.ink)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .leveretCard()
    }
}

/// Moves the workout of a day to another day of the week.
private struct MoveDaySheet: View {
    let day: PlanDay

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(model.planWeek.filter { $0.date != day.date && $0.date >= model.today }) { target in
                Button {
                    model.move(from: day.date, to: target.date)
                    dismiss()
                } label: {
                    AdaptiveRow(spacing: 12) {
                        Text(DayText.short(target.date))
                            .foregroundStyle(Tokens.Colour.ink)
                            .frame(minWidth: 100, alignment: .leading)
                        Text(target.title.map { "Swap with \($0)" } ?? "Free")
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
            .navigationTitle("Move \(day.title ?? "")")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium])
    }
}

/// The catalogue of workouts, grouped by family, to put on a day.
struct WorkoutCatalogueSheet: View {
    let date: String

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(RecordingFamily.allCases, id: \.self) { family in
                    let workouts = WorkoutCatalogue.all(cp: model.currentCp ?? 280).filter { $0.family == family }
                    if !workouts.isEmpty {
                        Section(family.title) {
                            ForEach(workouts) { workout in
                                Button {
                                    model.add(workout, on: date)
                                    dismiss()
                                } label: {
                                    VStack(alignment: .leading, spacing: 6) {
                                        HStack {
                                            Text(workout.title(unit: model.units))
                                                .scaledFont(16, weight: .semibold)
                                                .foregroundStyle(Tokens.Colour.ink)
                                            Spacer()
                                            Text(RunFormat.duration(seconds: workout.seconds))
                                                .scaledFont(14)
                                                .foregroundStyle(Tokens.Colour.muted)
                                        }
                                        WorkoutStrip(steps: workout.steps, height: 16)
                                        Text(workout.structure(unit: model.units))
                                            .scaledFont(13)
                                            .foregroundStyle(Tokens.Colour.muted)
                                    }
                                    .padding(.vertical, 4)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle(DayText.short(date))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}
