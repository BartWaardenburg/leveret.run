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

/// Sets or changes the goal race. The sheet stays open with the typed values until the server stored them.
struct GoalSheet: View {
    private enum Step: Equatable {
        case editing
        case sending
        /// Another device changed the plan first. The table shows both goals, and a second save starts from the newer plan.
        case changedElsewhere
        case notSaved(String)
    }

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var entry: GoalEntry?
    /// The goal race when the sheet opened.
    @State private var opened: GoalRace?
    @State private var step: Step = .editing

    var body: some View {
        NavigationStack {
            Form {
                if let entry { fields(Binding(get: { self.entry ?? entry }, set: { self.entry = $0 })) }
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { saveButton }
            .navigationTitle(opened == nil ? "New goal" : "Edit goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(step == .sending) }
            }
        }
        // A swipe must not drop the typed values of a conflict.
        .interactiveDismissDisabled(step == .sending || step == .changedElsewhere)
        .onAppear(perform: open)
    }

    @ViewBuilder
    private func fields(_ entry: Binding<GoalEntry>) -> some View {
        let value = entry.wrappedValue
        switch step {
        case .editing, .sending: EmptyView()
        case .changedElsewhere: conflict(value)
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
    }

    private func distances(_ entry: Binding<GoalEntry>) -> some View {
        Picker("Distance", selection: entry.distance) {
            ForEach(GoalEntry.Distance.allCases) { Text($0.title).tag($0) }
        }
    }

    private func problem(_ text: String) -> some View { ProblemLabel(text) }

    /// The typed goal next to the goal of the server.
    private func conflict(_ entry: GoalEntry) -> some View {
        let mine = values(entry.race(changing: opened, today: model.today, unit: model.units))
        let newer = values(model.trainingPlan?.goalRace)
        return ConflictSection(rows: ["Race", "Race date", "Distance \(model.units.symbol)", "Target time"].enumerated().map { index, name in
            .init(name: name, mine: mine[index], newer: newer[index])
        })
    }

    private func values(_ race: GoalRace?) -> [String] {
        guard let race else { return ["No goal", "-", "-", "-"] }
        return [
            race.name, DayText.short(race.date), model.units.number(km: race.distanceKm), RunFormat.duration(seconds: race.targetSeconds),
        ]
    }

    private var race: GoalRace? { entry?.race(changing: opened, today: model.today, unit: model.units) }

    private var canSave: Bool { step != .sending && race != nil && model.canSavePlan }

    private var saveButton: some View {
        Button {
            guard let race else { return }
            step = .sending
            Task { await save(race) }
        } label: {
            Text(step == .sending ? "Saving" : "Save goal")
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

    private func save(_ race: GoalRace) async {
        switch await model.saveGoal(race) {
        case .saved: dismiss()
        case .changedElsewhere: step = .changedElsewhere
        case let .notSaved(reason): step = .notSaved(reason)
        }
    }

    /// Fills the fields one time. A new goal starts on the Sunday that is 12 weeks after this week.
    private func open() {
        guard entry == nil else { return }
        opened = model.trainingPlan?.goalRace
        let monday = PlanWeek.dates(weekContaining: model.today).first ?? model.today
        entry = opened.map { GoalEntry($0, unit: model.units) } ?? GoalEntry(date: IsoDay.adding(12 * 7 + 6, to: monday) ?? model.today)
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
