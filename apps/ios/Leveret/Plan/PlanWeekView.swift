import LeveretCore
import SwiftUI

/// The Plan tab: the days of one week with their workouts, the weekly totals, the routes, and the stretches.
struct PlanWeekView: View {
    /// The sheets of the tab. One value drives them, so two sheets never compete.
    private enum Sheet: Identifiable {
        case pick(date: String, replacing: ScheduledRun?)
        case move(ScheduledRun)
        case plan(ScheduledRun)
        case adapt
        case build
        case goal

        var id: String {
            switch self {
            case let .pick(date, run): "pick-\(date)-\(run?.id ?? "")"
            case let .move(run): "move-\(run.id)"
            case let .plan(run): "plan-\(run.id)"
            case .adapt: "adapt"
            case .build: "build"
            case .goal: "goal"
            }
        }
    }

    @Environment(LeveretPhoneModel.self) private var model
    @State private var sheet: Sheet?
    @State private var removing: ScheduledRun?
    /// The recorded run whose review is open.
    @State private var reviewedId: String?
    /// The free runs of one day that the runner chooses from.
    @State private var choices: [RecordedRun] = []

    var body: some View {
        let monday = model.shownMonday
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                PlanBannerView()
                WeekNavigator(monday: monday)
                if model.hasShownWeek {
                    WeekSummaryCard(summary: model.weekSummary(containing: monday))
                }
                if generation?.stale == true, model.trainingPlan?.goalRace != nil {
                    AdaptiveRow(spacing: 12) {
                        SectionTitle(title: "Plan changed")
                        GlassPill("Rebuild plan", systemImage: "calendar.badge.clock", prominent: true) { sheet = .build }
                            .fixedSize()
                            .disabled(!model.canReachPlan)
                    }
                    .leveretCard()
                }
                if let week = model.blockWeek(containing: monday) {
                    BlockWeekCard(week: week, total: model.trainingPlan?.blockWeeks.count ?? 0, onAdapt: { sheet = .adapt })
                }
                if model.trainingPlan != nil || model.planLoadState == .loaded {
                    GoalCard(race: model.trainingPlan?.goalRace) { sheet = .goal }
                }
                if model.hasShownWeek {
                    UnreadableNotice(.plannedRun, model.unreadableCount(.scheduledRuns))
                    UnreadableNotice(.run, model.unreadableCount(.runs))
                    days(model.planWeek(containing: monday))
                } else if model.scheduleState == .failed {
                    failure
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 160)
                }
                RoutesCard()
                StretchesCard()
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .refreshable { await model.refresh() }
        .navigationTitle("Plan")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { SyncBadge() }.sharedBackgroundVisibility(.hidden)
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { sheet = .build } label: {
                        Label(generation == nil ? "Build plan" : "Rebuild plan", systemImage: "calendar.badge.clock")
                        if generation?.stale == true { Text("Changed") }
                    }
                    Button("Adapt plan", systemImage: "calendar.badge.exclamationmark") { sheet = .adapt }
                } label: {
                    Image(systemName: "calendar")
                }
                .accessibilityLabel("Plan actions")
                .disabled(!model.canReachPlan)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { sheet = .pick(date: firstFreeDay, replacing: nil) } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("Add a workout")
                .disabled(!model.canEditPlan)
            }
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case let .pick(date, replaced): WorkoutCatalogueSheet(date: date, replacing: replaced)
            case let .move(run): MoveDaySheet(run: run)
            case let .plan(run): PlanAndSendSheet(run: run)
            case .adapt: AdaptPlanSheet()
            case .build: BuildPlanSheet()
            case .goal: GoalSheet()
            }
        }
        .navigationDestination(for: RouteRecord.self) { route in
            RouteDetailView(routeId: route.id)
        }
        .navigationDestination(item: $reviewedId) { RunReviewView(runId: $0) }
    }

    private var generation: PlanGeneration? { model.trainingPlan?.generation }

    private func days(_ week: [PlanDay]) -> some View {
        VStack(spacing: 0) {
            ForEach(week) { day in
                ForEach(Array(day.entries.enumerated()), id: \.element.id) { index, entry in
                    if index > 0 || day.id != week.first?.id {
                        Divider().overlay(Tokens.Colour.line).padding(.leading, index > 0 ? 64 : 0)
                    }
                    PlanEntryRow(
                        date: day.date, entry: entry, showsDay: index == 0,
                        onMove: { sheet = .move($0) },
                        onLink: model.canEditPlan && PlanWeek.link(in: day) != nil ? { Task { await model.linkRun(in: day) } } : nil
                    )
                    .contentShape(Rectangle())
                    .onTapGesture { open(entry, on: day.date) }
                    .accessibilityAddTraits(.isButton)
                    .contextMenu { actions(for: entry, on: day.date) }
                    .removeDialog($removing, at: entry.run?.id)
                    .confirmationDialog("Open run", isPresented: showsChoices(of: entry), titleVisibility: .visible) {
                        reviewButtons(choices)
                    }
                }
            }
        }
        .leveretCard(padding: 0)
    }

    private var failure: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Plan not loaded", systemImage: "exclamationmark.triangle")
                .scaledFont(16)
                .foregroundStyle(Tokens.Colour.deepHeather)
            GlassPill("Retry", systemImage: "arrow.clockwise") { Task { await model.reloadSchedule() } }
        }
        .leveretCard()
    }

    @ViewBuilder
    private func actions(for entry: PlanEntry, on date: String) -> some View {
        if let run = entry.run {
            Group {
                Button("Pick workout", systemImage: "square.grid.2x2") { sheet = .pick(date: date, replacing: run) }
                Button("Move", systemImage: "arrow.up.arrow.down") { sheet = .move(run) }
                SkipButton(run: run)
                UnlockButton(run: run)
                Button("Remove", systemImage: "trash", role: .destructive) { removing = run }
            }
            .disabled(!model.canEdit(run))
        }
        if case let .reviews(runs) = entry.target { reviewButtons(runs) }
        Button("Add a workout", systemImage: "plus") { sheet = .pick(date: date, replacing: nil) }
            .disabled(!model.canEditPlan)
    }

    private func reviewButtons(_ runs: [RecordedRun]) -> some View {
        ForEach(runs, id: \.id) { run in
            let title = "Open \(model.run(id: run.id)?.displayTitle ?? "run"), \(model.units.text(meters: run.km * 1000))"
            Button(title, systemImage: "figure.run") { reviewedId = run.id }
        }
    }

    private func showsChoices(of entry: PlanEntry) -> Binding<Bool> {
        Binding(get: { !choices.isEmpty && entry.target == .reviews(choices) }, set: { if !$0 { choices = [] } })
    }

    /// The first day from today in the shown week without a workout, or else the first day that can take one.
    private var firstFreeDay: String {
        let days = model.planWeek(containing: model.shownMonday)
        let open = days.filter { $0.date >= model.today }
        return (open.first { $0.runs.isEmpty } ?? open.first ?? days.first)?.date ?? model.today
    }

    private func open(_ entry: PlanEntry, on date: String) {
        switch entry.target {
        case let .workout(run): sheet = .plan(run)
        case let .reviews(runs) where runs.count == 1: reviewedId = runs.first?.id
        case let .reviews(runs): choices = runs
        case .catalogue: if model.canEditPlan { sheet = .pick(date: date, replacing: nil) }
        }
    }
}

/// The name of the shown week between a button for the week before it and a button for the week after it.
///
/// A tap on the name shows the current week.
private struct WeekNavigator: View {
    let monday: String

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        HStack(spacing: 4) {
            step("chevron.left", "Previous week", by: -1)
            Button(action: model.showCurrentWeek) {
                Text(title)
                    .scaledFont(16, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity, minHeight: PhoneLayout.touchTarget)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows this week")
            step("chevron.right", "Next week", by: 1)
        }
        .padding(.horizontal, 4)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
    }

    private func step(_ symbol: String, _ label: String, by weeks: Int) -> some View {
        Button { model.showWeek(movedBy: weeks) } label: {
            Image(systemName: symbol)
                .scaledFont(15, weight: .semibold)
                .frame(minWidth: PhoneLayout.touchTarget, minHeight: PhoneLayout.touchTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Tokens.Colour.ink)
        .disabled(!model.canShowWeek(movedBy: weeks))
        .accessibilityLabel(label)
    }

    /// For example `Week 51 (14 to 20 Dec)`.
    private var title: String {
        IsoDay.epochDay(monday).map { WeekLabel.full(weekStart: $0) } ?? ""
    }
}

/// The result of a plan write that did not go as asked, at the top of a plan screen.
struct PlanBannerView: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        switch model.planBanner {
        case .conflict?:
            text("Changed on another device", symbol: "arrow.triangle.2.circlepath")
                .leveretCard()
        case .notSaved?:
            AdaptiveRow(spacing: 12) {
                text("Not saved", symbol: "exclamationmark.triangle")
                Spacer(minLength: 0)
                GlassPill("Retry", systemImage: "arrow.clockwise", action: model.retryPlanWrites)
                    .fixedSize()
                    .disabled(!model.canReachPlan)
                Button("Close", systemImage: "xmark", action: model.dismissPlanBanner)
                    .labelStyle(.iconOnly)
                    .foregroundStyle(Tokens.Colour.muted)
                    .frame(minWidth: PhoneLayout.touchTarget, minHeight: PhoneLayout.touchTarget)
            }
            .leveretCard()
        case nil:
            EmptyView()
        }
    }

    private func text(_ title: String, symbol: String) -> some View {
        Label(title, systemImage: symbol)
            .scaledFont(15, weight: .semibold)
            .foregroundStyle(Tokens.Colour.deepHeather)
    }
}

/// `Skip`, or `Restore` for a skipped run.
struct SkipButton: View {
    let run: ScheduledRun

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let isSkipped = run.status == .skipped
        Button(isSkipped ? "Restore" : "Skip", systemImage: isSkipped ? "arrow.uturn.backward" : "forward") {
            Task { await model.setSkipped(!isSkipped, run) }
        }
    }
}

/// `Unlock` for a locked run, which a new plan leaves as it is.
struct UnlockButton: View {
    let run: ScheduledRun

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        if run.isLocked {
            Button("Unlock", systemImage: "lock.open") { Task { await model.unlock(run) } }
        }
    }
}

extension View {
    /// Asks before the removal of a scheduled run. In a list, only the row of the run `id` shows the question.
    func removeDialog(_ run: Binding<ScheduledRun?>, at id: String?) -> some View {
        modifier(RemoveDialog(run: run, id: id))
    }

    /// Closes the plan sheet `sheet` after its write is on the server, and when its run is gone.
    func closesPlanSheet(_ sheet: UUID, of run: ScheduledRun?) -> some View {
        modifier(PlanSheetClosing(sheet: sheet, run: run))
    }
}

/// A retry can store the write of a sheet, and another device can remove its run. Both end the sheet.
private struct PlanSheetClosing: ViewModifier {
    let sheet: UUID
    let run: ScheduledRun?

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    func body(content: Content) -> some View {
        content
            .onChange(of: model.finishedPlanSheet) { _, finished in
                if finished == sheet { dismiss() }
            }
            .onChange(of: run.map { model.scheduledRun(id: $0.id) == nil } ?? false) { _, isGone in
                guard isGone, let run else { return }
                model.explainLostRun(run.id)
                dismiss()
            }
    }
}

private struct RemoveDialog: ViewModifier {
    @Binding var run: ScheduledRun?
    let id: String?

    @Environment(LeveretPhoneModel.self) private var model

    func body(content: Content) -> some View {
        content.confirmationDialog(
            "Remove \(run?.name ?? "")?",
            isPresented: Binding(get: { run != nil && run?.id == id }, set: { if !$0 { run = nil } }),
            titleVisibility: .visible, presenting: run
        ) { run in
            Button("Remove", role: .destructive) {
                Task { await model.removeScheduled(run) }
            }
        }
    }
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
        GlassPill("Adapt", systemImage: "calendar.badge.exclamationmark", action: onAdapt).fixedSize().disabled(!model.canReachPlan)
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

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            CompareGrid {
                CompareHeader(name: "Measure", columns: Self.columns)
                row(
                    model.units.columnName, done: model.units.value(km: summary.doneKm),
                    planned: summary.plannedKm.map(model.units.value(km:)), digits: 1
                )
                row("Load", done: summary.doneLoad?.value, planned: summary.plannedLoad, digits: 0, isEstimate: summary.doneLoad?.isEstimate == true)
            }
            VStack(spacing: 6) {
                HairlineBar(fraction: summary.kmProgress, colour: Tokens.Colour.olive)
                HairlineBar(fraction: summary.loadProgress, colour: summary.isOverBudget ? Tokens.Colour.deepHeather : Tokens.Colour.ochre)
            }
            .accessibilityHidden(true)
        }
        .leveretCard()
    }

    private static let columns = ["Done", "Planned", "Gap"]

    /// One measure of the week. The gap is the part of the plan that is left, and it is negative above the plan.
    /// A value of `nil` is not known. The gap of an estimate is an estimate.
    private func row(_ name: String, done: Double?, planned: Double?, digits: Int, isEstimate: Bool = false) -> CompareRow {
        let mark = isEstimate ? "~" : ""
        var gap = "-"
        if let done, let planned { gap = PlanAdaptationModel.shownChange(from: done, to: planned, digits: digits) }
        if gap.hasPrefix("+") { gap.removeFirst() }
        return CompareRow(
            name: name,
            columns: Self.columns,
            values: [
                done.map { mark + RunFormat.fixed($0, digits: digits) } ?? "-",
                planned.map { RunFormat.fixed($0, digits: digits) } ?? "-",
                gap == "-" ? gap : mark + gap,
            ],
            strongColumn: 0
        )
    }
}

/// One row of a day: the weekday, the status dot, the workout with its state and strip, and the distance.
private struct PlanEntryRow: View {
    let date: String
    let entry: PlanEntry
    /// `true` for the first row of the day. A second workout stands under the same day.
    let showsDay: Bool
    let onMove: (ScheduledRun) -> Void
    /// Links the recorded run to the workout of the day, or `nil` when the pair is not clear.
    let onLink: (() -> Void)?

    @Environment(LeveretPhoneModel.self) private var model
    @ScaledMetric(relativeTo: .body) private var dayWidth: CGFloat = 36
    @ScaledMetric(relativeTo: .body) private var distanceWidth: CGFloat = 72
    @Environment(\.dynamicTypeSize) private var typeSize

    private var status: PlanDayStatus { PlanWeek.status(of: entry, today: model.today) }

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        if showsDay {
                            Text("\(weekday) \(dayNumber)")
                                .scaledFont(16, weight: .semibold)
                                .foregroundStyle(dayColour)
                        }
                        progress
                    }
                    workout
                    if let distance {
                        Text(distance).scaledFont(16, weight: .medium).foregroundStyle(Tokens.Colour.ink)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .center, spacing: 12) {
                    VStack(spacing: 0) {
                        if showsDay {
                            Text(weekday).scaledFont(13, weight: .medium).foregroundStyle(Tokens.Colour.muted)
                            Text(dayNumber).scaledFont(18, weight: .semibold).foregroundStyle(dayColour)
                        }
                    }
                    .frame(width: dayWidth)
                    StatusDot(status: status).accessibilityHidden(true)
                    workout
                    Spacer(minLength: 8)
                    progress
                    Text(distance ?? "")
                        .scaledFont(16, weight: .medium)
                        .foregroundStyle(status == .missed ? Tokens.Colour.muted : Tokens.Colour.ink)
                        .lineLimit(1)
                        .frame(width: distanceWidth, alignment: .trailing)
                }
            }
        }
        .padding(.horizontal, PhoneLayout.cardPadding)
        .padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }

    private var dayColour: Color { date == model.today ? Tokens.Colour.deepOlive : Tokens.Colour.ink }

    private var weekday: String { IsoDay.epochDay(date).map(DayText.weekday) ?? "" }

    private var dayNumber: String { "\(Int(date.suffix(2)) ?? 0)" }

    /// A spinner while a write of the row waits for the server. A new workout has no row yet, so its rest day shows it.
    @ViewBuilder private var progress: some View {
        if entry.run.map(model.isWriting) ?? model.isWriting(on: date) {
            ProgressView().controlSize(.small)
        }
    }

    private var title: String {
        switch entry {
        case let .scheduled(run, _): run.name
        case .open: "Open run"
        case .rest: "Rest"
        }
    }

    private var workout: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(title)
                    .scaledFont(16, weight: status == .rest ? .regular : .semibold)
                    .foregroundStyle(status == .rest ? Tokens.Colour.muted : Tokens.Colour.ink)
                    .strikethrough(status == .skipped, color: Tokens.Colour.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if entry.run?.isLocked == true {
                    Image(systemName: "lock.fill")
                        .scaledFont(12)
                        .foregroundStyle(Tokens.Colour.muted)
                        .accessibilityLabel("Locked")
                }
            }
            stateLine
            if let steps = entry.run?.steps, !steps.isEmpty {
                WorkoutStrip(steps: steps, height: 10).opacity(status == .skipped ? 0.35 : 1)
            }
        }
    }

    @ViewBuilder private var stateLine: some View {
        if let state {
            HStack(spacing: 14) {
                Text(state)
                    .scaledFont(13)
                    .foregroundStyle(status == .missed ? Tokens.Colour.deepHeather : Tokens.Colour.muted)
                if case let .scheduled(run, _) = entry, status == .missed, !typeSize.isAccessibilitySize {
                    Group {
                        Button("Move") { onMove(run) }
                        Button("Skip") { Task { await model.setSkipped(true, run) } }
                    }
                    .buttonStyle(.plain)
                    .scaledFont(13, weight: .semibold)
                    .foregroundStyle(model.canEdit(run) ? Tokens.Colour.ink : Tokens.Colour.muted)
                    .disabled(!model.canEdit(run))
                }
                if case .open = entry, let onLink {
                    Button("Link", action: onLink)
                        .buttonStyle(.plain)
                        .scaledFont(13, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.ink)
                }
            }
        }
    }

    private var state: String? {
        guard let title = status.title else { return nil }
        if let run = entry.run, status == .planned || status == .today, model.isOnWatch(run) { return "\(title), on Watch" }
        return title
    }

    private var distance: String? {
        entry.km.map { "\(model.units.number(km: $0)) \(model.units.symbol)" }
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
            UnreadableNotice(.route, model.unreadableCount(.routes))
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

/// Moves a run to another day of its week. A planned run on that day takes the old day.
struct MoveDaySheet: View {
    let run: ScheduledRun

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var sheet = UUID()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: PhoneLayout.gutter) {
                    PlanBannerView()
                    VStack(spacing: 0) {
                        if targets.contains(where: { swap(on: $0) != nil }) {
                            HStack {
                                Spacer()
                                ColumnLabel(text: "Load")
                            }
                            .padding(.bottom, 4)
                        }
                        ForEach(targets, id: \.self) { date in
                            if date != targets.first { Divider().overlay(Tokens.Colour.line) }
                            row(date)
                        }
                    }
                    .leveretCard()
                    .disabled(!model.canEdit(current))
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .navigationTitle("Move \(run.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .closesPlanSheet(sheet, of: run)
    }

    /// The run as the store has it now. A conflict brings a new revision while the sheet is open.
    private var current: ScheduledRun { model.scheduledRun(id: run.id) ?? run }

    /// The days from today to the end of the shown week, or of the current week for a run of an earlier week.
    private var targets: [String] {
        let week = PlanWeek.dates(weekContaining: max(current.date, model.today))
        return week.filter { $0 >= model.today && $0 != current.date }
    }

    private func swap(on date: String) -> ScheduledRun? {
        PlanWeek.swapTarget(for: current, on: date, in: model.schedule?.runs ?? [])
    }

    private func row(_ date: String) -> some View {
        let swap = swap(on: date)
        return Button {
            Task { await model.move(current, to: date, closing: sheet) }
        } label: {
            AdaptiveRow(spacing: 12) {
                Text(DayText.short(date))
                    .scaledFont(16)
                    .foregroundStyle(Tokens.Colour.ink)
                    .frame(minWidth: 92, alignment: .leading)
                Text(swap.map { "Swap with \($0.name)" } ?? "Free")
                    .scaledFont(16)
                    .foregroundStyle(Tokens.Colour.muted)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if model.isWriting(current) {
                    ProgressView().controlSize(.small)
                } else {
                    Text(swap?.totals.load.map(RunFormat.whole) ?? "")
                        .scaledFont(16)
                        .foregroundStyle(Tokens.Colour.ink)
                }
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
