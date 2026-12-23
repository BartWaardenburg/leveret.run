import LeveretCore
import SwiftUI

/// The plan to the goal race against the present plan. `Apply` stores it, and until then the server changes nothing.
struct BuildPlanSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var showsGoal = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                    if !model.canReachPlan { status("Offline", symbol: "wifi.slash") }
                    content
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .safeAreaInset(edge: .bottom) { if preview != nil { applyButton } }
            .navigationTitle(model.trainingPlan?.generation == nil ? "Build plan" : "Rebuild plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(isApplying) }
            }
        }
        .interactiveDismissDisabled(isApplying)
        .sheet(isPresented: $showsGoal, onDismiss: build) { GoalSheet() }
        // The build sends waiting edits, so it does not stop with the view.
        .onAppear { build() }
        .onDisappear(perform: model.closePlanBuild)
        .onChange(of: model.planBuild?.phase) { _, phase in
            if phase == nil || phase == .applied { dismiss() }
        }
    }

    @ViewBuilder private var content: some View {
        switch model.planBuild?.phase {
        case nil, .loading, .applied:
            ProgressView().frame(maxWidth: .infinity, minHeight: 240)
        case let .ready(plan), let .applying(plan):
            GeneratedPlanView(plan: plan)
        case let .refused(reason):
            refusal(reason)
        case .editsNotSent:
            failure("Changes not sent")
        case .changedElsewhere:
            failure(PhoneAPIError.conflict.message)
        case .notConfirmed:
            failure("Plan not confirmed")
        case .failed:
            failure("Not loaded")
        }
    }

    private var preview: GeneratedPlan? {
        switch model.planBuild?.phase {
        case let .ready(plan), let .applying(plan): plan
        default: nil
        }
    }

    private var isApplying: Bool {
        if case .applying = model.planBuild?.phase { true } else { false }
    }

    private var applyButton: some View {
        Button {
            Task { await model.applyPlanBuild() }
        } label: {
            Text(isApplying ? "Saving" : "Apply")
                .scaledFont(17, weight: .semibold)
                .foregroundStyle(Tokens.Colour.canvas)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        .tint(Tokens.Colour.deepOlive)
        .disabled(isApplying || !model.canReachPlan)
        .padding(PhoneLayout.gutter)
        .background(.bar)
    }

    private func build() { Task { await model.startPlanBuild() } }

    private func status(_ title: String, symbol: String) -> some View {
        Label(title, systemImage: symbol)
            .scaledFont(16, weight: .semibold)
            .foregroundStyle(Tokens.Colour.deepHeather)
            .leveretCard()
    }

    @ViewBuilder
    private func refusal(_ reason: PlanRefusal) -> some View {
        switch reason {
        case .noGoal, .raceInPast, .raceTooFar:
            problem(reason.title) {
                GlassPill(reason == .noGoal ? "Add goal" : "Edit goal", systemImage: "flag") { showsGoal = true }.disabled(!model.canSavePlan)
            }
        case .noCp, .invalidDate:
            status(reason.title, symbol: "exclamationmark.triangle")
        }
    }

    private func failure(_ title: String) -> some View {
        problem(title) { GlassPill("Retry", systemImage: "arrow.clockwise", action: build).disabled(!model.canReachPlan) }
    }

    private func problem(_ title: String, @ViewBuilder action: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(title, systemImage: "exclamationmark.triangle")
                .scaledFont(16)
                .foregroundStyle(Tokens.Colour.deepHeather)
            action()
        }
        .leveretCard()
    }
}

/// The runs that the plan adds, changes and removes, and the values of each week before and after.
struct GeneratedPlanView: View {
    let plan: GeneratedPlan

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    private static let columns = ["Before", "After", "Change"]

    var body: some View {
        if let race = plan.plan.goalRace {
            VStack(alignment: .leading, spacing: 4) {
                Text(race.name).displayFont(24).foregroundStyle(Tokens.Colour.ink).fixedSize(horizontal: false, vertical: true)
                Text(DayText.short(race.date)).scaledFont(14).foregroundStyle(Tokens.Colour.muted)
            }
        }
        VStack(alignment: .leading, spacing: 12) {
            if plan.changesNoRun {
                Text("No changed runs").scaledFont(16, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
            } else {
                AdaptiveRow {
                    Readout(value: "\(plan.added.count)", label: "Added")
                    Readout(value: "\(plan.changed.count)", label: "Changed")
                    Readout(value: "\(plan.removed.count)", label: "Removed")
                }
            }
            UnreadableNotice(.run, plan.unreadableIds)
        }
        .leveretCard()
        if !plan.changed.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title: "Changed")
                ForEach(plan.changed, id: \.before.id) { change in
                    Divider().overlay(Tokens.Colour.line)
                    changedRun(change)
                }
            }
            .leveretCard()
        }
        if !plan.removed.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title: "Removed")
                ForEach(plan.removed) { line($0) }
            }
            .leveretCard()
        }
        CompareGrid {
            CompareHeader(name: "Week", columns: Self.columns)
            ForEach(plan.weeks) { week in
                Divider().overlay(Tokens.Colour.line)
                Text(Self.title(week))
                    .scaledFont(15, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                row("Load", week.loadBefore, week.loadAfter)
                row("Long run \(model.units.symbol)", model.units.value(km: week.longKmBefore), model.units.value(km: week.longKmAfter), digits: 1)
                row("Runs", Double(week.runsBefore), Double(week.runsAfter))
                FactLine("Kept runs \(week.kept)", "Fitness \(PlanAdaptationModel.signed(week.fitnessRise, digits: 1))")
                    .scaledFont(13)
                    .foregroundStyle(Tokens.Colour.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .leveretCard()
    }

    /// The date of the Monday and the phase, for example `14 Dec, Build`.
    static func title(_ week: PlanWeekDiff) -> String { "\(DayText.dayMonth(week.weekStart)), \(week.phase.title)" }

    private func row(_ name: String, _ before: Double, _ after: Double, digits: Int = 0) -> CompareRow {
        CompareRow(
            name: name,
            columns: Self.columns,
            values: [
                RunFormat.fixed(before, digits: digits), RunFormat.fixed(after, digits: digits),
                PlanAdaptationModel.shownChange(from: before, to: after, digits: digits),
            ],
            strongColumn: 1
        )
    }

    @ViewBuilder
    private func changedRun(_ change: PlanRunChange) -> some View {
        if typeSize.isAccessibilitySize {
            ForEach(Array([("Before", change.before), ("After", change.after)].enumerated()), id: \.offset) { _, side in
                Text(side.0).scaledFont(13).foregroundStyle(Tokens.Colour.muted)
                line(side.1)
            }
        } else {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 8) {
                gridLine("Before", change.before)
                gridLine("After", change.after)
            }
            .scaledFont(15)
        }
    }

    private func gridLine(_ label: String, _ run: PlanRun) -> some View {
        GridRow {
            Text(label).foregroundStyle(Tokens.Colour.muted).accessibilityLabel("\(label), \(run.name), \(DayText.short(run.date))")
            Text(run.name)
                .foregroundStyle(Tokens.Colour.ink)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)
            Text(DayText.short(run.date)).foregroundStyle(Tokens.Colour.muted).lineLimit(1).gridColumnAlignment(.trailing).accessibilityHidden(true)
        }
    }

    private func line(_ run: PlanRun) -> some View {
        AdaptiveRow(spacing: 12) {
            Text(run.name).foregroundStyle(Tokens.Colour.ink).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Text(DayText.short(run.date)).foregroundStyle(Tokens.Colour.muted)
        }
        .scaledFont(15)
        .accessibilityElement(children: .combine)
    }
}
