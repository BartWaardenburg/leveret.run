import LeveretCore
import SwiftUI

/// Adapts the training block to a vacation, an illness, a missed week or a B-race.
///
/// The runner picks the kind, the days and the capacity, and sees each changed week before the change goes to the server.
struct AdaptPlanSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var kind: PlanAdaptationKind = .vacation
    @State private var start = Date()
    @State private var end = Date()
    @State private var capacity: Double = PlanAdaptationModel.defaultCapacityPct(.vacation)
    @State private var isSending = false
    /// The values that the form shows before the runner changes one.
    @State private var untouched: PlanAdaptation?

    var body: some View {
        let adaptation = draft
        let before = model.trainingPlan?.blockWeeks ?? []
        let changes = PlanAdaptationModel.changes(before: before, after: PlanAdaptationModel.apply(adaptation, to: before))
        NavigationStack {
            Form {
                Section {
                    Picker("Reason", selection: $kind) {
                        ForEach(PlanAdaptationKind.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
                Section("Days") {
                    DatePicker("First day", selection: $start, displayedComponents: .date)
                    if kind != .bRace {
                        DatePicker("Last day", selection: $end, in: start..., displayedComponents: .date)
                    }
                }
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("Capacity")
                            Spacer()
                            Text("\(RunFormat.whole(capacity))%")
                                .scaledFont(17, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.ink)
                        }
                        Slider(value: $capacity, in: 0...100, step: 5)
                            .tint(Tokens.Colour.olive)
                            .accessibilityLabel("Capacity")
                            .accessibilityValue("\(RunFormat.whole(capacity)) percent")
                    }
                }
                PlanAccessSection()
                Section {
                    if model.planLoadState != .loaded {
                        Text("Plan not loaded")
                            .foregroundStyle(Tokens.Colour.muted)
                    } else if before.isEmpty {
                        Text("No training block")
                            .foregroundStyle(Tokens.Colour.muted)
                    } else if changes.isEmpty {
                        Text("No changed weeks")
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    if model.planLoadState == .loaded, !changes.isEmpty { WeekChangeTable(changes: changes) }
                } header: {
                    Text("Before and after")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                Button {
                    isSending = true
                    model.errorMessage = nil
                    Task {
                        if await model.applyAdaptation(adaptation) { dismiss() }
                        isSending = false
                    }
                } label: {
                    Text(isSending ? "Saving" : "Apply changes")
                        .scaledFont(17, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.canvas)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(Tokens.Colour.deepOlive)
                .disabled(isSending || !isValid || !model.canSavePlan)
                .padding(PhoneLayout.gutter)
                .background(.bar)
            }
            .showsFormErrors()
            .navigationTitle("Adapt plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onChange(of: kind) { _, newKind in
                capacity = PlanAdaptationModel.defaultCapacityPct(newKind)
                end = start.addingTimeInterval(Double(PlanAdaptationModel.defaultDays(newKind) - 1) * 86400)
            }
            .onChange(of: start) { _, newStart in
                if end < newStart { end = newStart }
            }
            .onAppear {
                end = start.addingTimeInterval(Double(PlanAdaptationModel.defaultDays(kind) - 1) * 86400)
                untouched = draft
            }
        }
        .interactiveDismissDisabled(isSending || (untouched != nil && adaptation != untouched))
    }

    private var startDay: String { IsoDay.string(from: start) }
    private var endDay: String { kind == .bRace ? startDay : IsoDay.string(from: end) }
    private var isValid: Bool { startDay <= endDay }

    private var draft: PlanAdaptation {
        PlanAdaptation(id: "draft", kind: kind, startDate: startDay, endDate: endDay, capacityPct: capacity)
    }
}

/// Tells why the plan cannot change now: no connection, or no plan from the server yet. Empty while it can.
struct PlanAccessSection: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var isReloading = false

    var body: some View {
        if !model.canReachPlan {
            Section {
                Label("Offline", systemImage: "wifi.slash")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.deepHeather)
            }
        } else if !model.canSavePlan {
            Section {
                Label("Could not load plan. Changes disabled.", systemImage: "exclamationmark.triangle")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.deepHeather)
                Button(isReloading ? "Loading plan" : "Retry", systemImage: "arrow.clockwise") {
                    isReloading = true
                    Task {
                        await model.reloadPlan()
                        isReloading = false
                    }
                }
                .disabled(isReloading)
            }
        }
    }
}

/// The changed weeks with the load and the long run before and after, and the signed change.
///
/// All weeks share one grid, so the values of each week stand in the same columns.
private struct WeekChangeTable: View {
    let changes: [PlanWeekChange]

    @Environment(LeveretPhoneModel.self) private var model

    private static let columns = ["Before", "After", "Change"]

    var body: some View {
        CompareGrid {
            CompareHeader(name: "Week", columns: Self.columns)
            ForEach(changes) { change in
                Divider()
                Text("Week \(change.weekNumber), \(DayText.short(change.startDate))")
                    .scaledFont(15, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                CompareRow(
                    name: "Load",
                    columns: Self.columns,
                    values: [
                        RunFormat.fixed(change.loadBefore, digits: 0),
                        RunFormat.fixed(change.loadAfter, digits: 0),
                        PlanAdaptationModel.shownChange(from: change.loadBefore, to: change.loadAfter),
                    ],
                    strongColumn: 2
                )
                CompareRow(
                    name: "Long run \(model.units.symbol)",
                    columns: Self.columns,
                    values: [
                        model.units.number(km: change.longRunBefore),
                        model.units.number(km: change.longRunAfter),
                        PlanAdaptationModel.shownChange(from: model.units.value(km: change.longRunBefore), to: model.units.value(km: change.longRunAfter), digits: 1),
                    ],
                    strongColumn: 2
                )
                if change.becomesBRace { note("Becomes a B-race week", systemImage: "flag") }
                if change.becomesDeload { note("Becomes a deload week", systemImage: "arrow.down.right") }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 4)
    }

    private func note(_ text: String, systemImage: String) -> some View {
        Label(text, systemImage: systemImage)
            .scaledFont(15)
            .foregroundStyle(Tokens.Colour.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
