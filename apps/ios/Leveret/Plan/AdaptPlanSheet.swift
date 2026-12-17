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
    @State private var isReloading = false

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
                            Text("\(Int(capacity)) %")
                                .font(.system(size: 17, weight: .semibold).monospacedDigit())
                                .foregroundStyle(Tokens.Colour.ink)
                        }
                        Slider(value: $capacity, in: 0...100, step: 5)
                            .tint(Tokens.Colour.olive)
                            .accessibilityLabel("Capacity")
                            .accessibilityValue("\(Int(capacity)) percent")
                    }
                } footer: {
                    Text("The share of your normal training that stays possible on these days.")
                }
                if !model.canSavePlan {
                    Section {
                        Label("The plan did not load from the server. Changes stay off until the plan loads, so the plan on the server stays safe.", systemImage: "exclamationmark.triangle")
                            .font(.system(size: 15))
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
                Section {
                    if !model.canSavePlan {
                        Text("Load the plan to see the changed weeks.")
                            .foregroundStyle(Tokens.Colour.muted)
                    } else if before.isEmpty {
                        Text("No training block on the server yet. The change is stored with the plan.")
                            .foregroundStyle(Tokens.Colour.muted)
                    } else if changes.isEmpty {
                        Text("These days are outside the training block.")
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    ForEach(changes) { change in
                        WeekChangeRow(change: change)
                    }
                } header: {
                    Text("Before and after")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                Button {
                    isSending = true
                    Task {
                        var stored = adaptation
                        stored.id = UUID().uuidString.lowercased()
                        if await model.applyAdaptation(stored) { dismiss() }
                        isSending = false
                    }
                } label: {
                    Text(isSending ? "Saving" : "Apply changes")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Tokens.Colour.canvas)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(Tokens.Colour.deepOlive)
                .disabled(isSending || !isValid || !model.canSavePlan)
                .padding(PhoneLayout.gutter)
                .background(.bar)
            }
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
            }
        }
    }

    private var startDay: String { IsoDay.string(from: start) }
    private var endDay: String { kind == .bRace ? startDay : IsoDay.string(from: end) }
    private var isValid: Bool { startDay <= endDay }

    private var draft: PlanAdaptation {
        PlanAdaptation(id: "draft", kind: kind, startDate: startDay, endDate: endDay, capacityPct: capacity)
    }
}

/// One changed week with the load and the long run before and after, and the signed change.
private struct WeekChangeRow: View {
    let change: PlanWeekChange

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Week \(change.weekNumber) · \(DayText.short(change.startDate))")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Tokens.Colour.ink)
            row("Load", before: "\(Int(change.loadBefore))", after: "\(Int(change.loadAfter))", delta: PlanAdaptationModel.signed(change.loadDelta), unit: "RSS")
            row(
                "Long run",
                before: RunFormat.fixed(change.longRunBefore, digits: 1),
                after: RunFormat.fixed(change.longRunAfter, digits: 1),
                delta: PlanAdaptationModel.signed(change.longRunDelta, digits: 1),
                unit: "km"
            )
            if change.becomesBRace {
                Label("Becomes a B-race week", systemImage: "flag")
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.ink)
            }
            if change.becomesDeload {
                Label("Becomes a deload week", systemImage: "arrow.down.right")
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.ink)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private func row(_ label: String, before: String, after: String, delta: String, unit: String) -> some View {
        HStack {
            Text(label).foregroundStyle(Tokens.Colour.muted)
            Spacer()
            Text("\(before) → \(after) \(unit)")
                .foregroundStyle(Tokens.Colour.ink)
            Text(delta)
                .font(.system(size: 15, weight: .semibold).monospacedDigit())
                .foregroundStyle(Tokens.Colour.ink)
                .frame(width: 64, alignment: .trailing)
        }
        .font(.system(size: 15).monospacedDigit())
    }
}
