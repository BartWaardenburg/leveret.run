import LeveretCore
import SwiftUI

/// The goal race of the plan, with the button that changes it.
struct GoalCard: View {
    let race: GoalRace?
    let onEdit: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        AdaptiveRow(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(title: race?.title ?? "No goal")
                if let race {
                    GoalRaceFacts(race: race)
                    Text("Target \(RunFormat.duration(seconds: race.targetSeconds))")
                        .scaledFont(14)
                        .foregroundStyle(Tokens.Colour.muted)
                }
            }
            Spacer(minLength: 0)
            GlassPill(race == nil ? "Add goal" : "Edit goal", systemImage: "flag", action: onEdit)
                .fixedSize()
                .disabled(!model.canSavePlan)
        }
        .leveretCard()
    }
}

/// Sets, changes or deletes the goal race. The sheet stays open with the typed values until the server stored them.
struct GoalSheet: View {
    private enum Step: Equatable {
        case editing
        case sending(deletes: Bool)
        /// Another device changed the plan first. The table shows both goals, and a second save or delete starts from the newer plan.
        case changedElsewhere(deletes: Bool)
        case notSaved(String)
    }

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var edit: GoalEdit?
    @State private var step: Step = .editing
    @State private var confirmsDelete = false

    private var isSending: Bool { if case .sending = step { true } else { false } }
    private var hasConflict: Bool { if case .changedElsewhere = step { true } else { false } }

    var body: some View {
        NavigationStack {
            Form {
                if let edit {
                    fields(edit, Binding(get: { self.edit?.entry ?? edit.entry }, set: { self.edit?.entry = $0 }))
                } else {
                    PlanAccessSection()
                }
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { saveButton }
            .navigationTitle(edit.map { $0.opened == nil ? "New goal" : "Edit goal" } ?? "Goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(isSending) }
            }
        }
        // A swipe must not drop the typed values of a conflict.
        .interactiveDismissDisabled(isSending || hasConflict)
        .onAppear(perform: open)
        .onChange(of: model.planLoadState) { open() }
    }

    @ViewBuilder
    private func fields(_ edit: GoalEdit, _ entry: Binding<GoalEntry>) -> some View {
        let value = entry.wrappedValue
        switch step {
        case .editing, .sending: EmptyView()
        case let .changedElsewhere(deletes): ConflictSection(rows: edit.conflictRows(unit: model.units, deletes: deletes))
        case let .notSaved(reason): Section { problem(reason) }
        }
        PlanAccessSection()
        Section {
            LabeledContent("Race") {
                TextField("Race", text: entry.name, prompt: Text(value.distance == .other ? "Name" : value.distance.title))
                    .multilineTextAlignment(.trailing)
            }
            // A menu cuts a long name at the largest sizes. A link breaks it over two lines.
            if typeSize.isAccessibilitySize {
                distances(entry).pickerStyle(.navigationLink)
            } else {
                distances(entry)
            }
            if value.distance == .other {
                LabeledContent("Length \(model.units.symbol)") {
                    TextField("Length \(model.units.symbol)", text: entry.length)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                }
                if !value.length.isEmpty, value.meters(unit: model.units) == nil { problem("Not a distance") }
            }
            DatePicker("Race date", selection: day(entry.date), displayedComponents: .date)
            if !value.isDay(from: model.today) { problem("Date is in the past") }
        }
        Section {
            LabeledContent("Target time") {
                TextField("Target time", text: entry.time, prompt: Text("h:mm:ss"))
                    .keyboardType(.numbersAndPunctuation)
                    .autocorrectionDisabled()
                    .multilineTextAlignment(.trailing)
            }
            if let meters = value.meters(unit: model.units) {
                if let seconds = value.seconds(unit: model.units) {
                    LabeledContent("Pace \(model.units.paceSymbol)") {
                        Text(RunFormat.pace(secondsPerKm: Double(seconds) / (meters / 1000), unit: model.units))
                    }
                } else if !value.time.isEmpty {
                    problem("Use h:mm:ss")
                }
            }
        }
        if let race = edit.base?.goalRace {
            Section {
                Button(step == .sending(deletes: true) ? "Deleting" : "Delete goal", role: .destructive) { confirmsDelete = true }
                    .disabled(isSending || !model.canSavePlan)
                    .confirmationDialog("Delete \(race.name)?", isPresented: $confirmsDelete, titleVisibility: .visible) {
                        Button("Delete goal", role: .destructive) { send(nil) }
                    }
            }
        }
    }

    private func distances(_ entry: Binding<GoalEntry>) -> some View {
        Picker("Distance", selection: entry.distance) {
            ForEach(GoalEntry.Distance.allCases) { Text($0.title).tag($0) }
        }
    }

    private func problem(_ text: String) -> some View { ProblemLabel(text) }

    private var race: GoalRace? { edit?.race(today: model.today, unit: model.units) }

    private var canSave: Bool { !isSending && race != nil && model.canSavePlan }

    private var saveButton: some View {
        Button {
            if let race { send(race) }
        } label: {
            Text(step == .sending(deletes: false) ? "Saving" : "Save goal")
                .scaledFont(17, weight: .semibold)
                .foregroundStyle(canSave ? Tokens.Colour.canvas : Tokens.Colour.muted)
                .frame(maxWidth: .infinity, minHeight: 56)
                .background(Capsule().fill(canSave ? Tokens.Colour.deepOlive : Tokens.Colour.line))
        }
        .buttonStyle(.plain)
        .disabled(!canSave)
        .padding(PhoneLayout.gutter)
        .background(.bar)
    }

    /// Sends the goal of the fields, or `nil` to delete the goal.
    private func send(_ race: GoalRace?) {
        step = .sending(deletes: race == nil)
        Task {
            switch await model.saveGoal(race, from: edit?.base) {
            case .saved: dismiss()
            case let .changedElsewhere(newer):
                edit?.continue(from: newer)
                step = .changedElsewhere(deletes: race == nil)
            case let .notSaved(reason): step = .notSaved(reason)
            }
        }
    }

    /// Fills the fields one time. A plan that did not load yet is not known, so the form waits for it.
    private func open() {
        guard edit == nil, model.planLoadState == .loaded else { return }
        edit = GoalEdit(plan: model.trainingPlan, today: model.today, unit: model.units)
    }

    /// The day as a moment in the time zone of the phone, for the date picker.
    private func day(_ date: Binding<String>) -> Binding<Date> {
        Binding {
            let parts = date.wrappedValue.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3 else { return Date() }
            return Calendar(identifier: .gregorian).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)) ?? Date()
        } set: {
            date.wrappedValue = IsoDay.string(from: $0)
        }
    }
}
