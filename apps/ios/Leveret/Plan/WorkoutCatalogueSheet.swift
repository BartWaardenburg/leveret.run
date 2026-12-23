import LeveretCore
import SwiftUI

/// The saved workouts and the templates, to put on a day or in the place of a planned run.
struct WorkoutCatalogueSheet: View {
    let date: String
    /// The run that gets the new workout, or `nil` to add a run.
    let replacing: ScheduledRun?

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var family: RecordingFamily?
    @State private var sheet = UUID()
    /// The replaced run that the runner saw before the pick.
    @State private var opened: ScheduledRun?

    init(date: String, replacing: ScheduledRun? = nil) {
        self.date = date
        self.replacing = replacing
        _opened = State(initialValue: replacing)
    }

    var body: some View {
        NavigationStack {
            Group {
                if let library = model.workoutLibrary {
                    list(library)
                } else if model.workoutLibraryFailed {
                    ContentUnavailableView {
                        Label("Workouts not loaded", systemImage: "exclamationmark.triangle")
                    } actions: {
                        Button("Retry") { Task { await model.reloadWorkoutLibrary() } }.buttonStyle(.glass)
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .leveretScreen()
            .navigationTitle(DayText.short(date))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .navigationDestination(for: WorkoutTemplate.self) { template in
                TemplateDetailView(template: template, action: actionTitle) { await add($0) }
            }
        }
        .closesPlanSheet(sheet, of: replacing)
        .task { if model.workoutLibrary == nil, model.workoutLibraryFailed { await model.reloadWorkoutLibrary() } }
    }

    private var actionTitle: String { replacing == nil ? "Add" : "Replace" }

    private func list(_ library: WorkoutLibrary) -> some View {
        let saved = library.saved.filter { matches($0.workout.name, $0.workout.family) }
        let templates = library.templates.filter { matches($0.name, $0.family) }
        return ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                PlanBannerView()
                chips
                UnreadableNotice(.workout, model.unreadableCount(.workouts))
                if !saved.isEmpty {
                    SectionTitle(title: "Saved").padding(.top, 6)
                    ForEach(saved) { workout in
                        AdaptiveRow(spacing: 12) {
                            Text(workout.workout.name)
                                .displayFont(20)
                                .foregroundStyle(Tokens.Colour.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            FamilyPill(family: workout.workout.family)
                            GlassPill("Pick") { Task { await add(.saved(workoutId: workout.id)) } }
                                .fixedSize()
                                .disabled(!canAdd)
                                .accessibilityLabel("Pick \(workout.workout.name)")
                        }
                        .leveretCard()
                    }
                }
                if !templates.isEmpty {
                    SectionTitle(title: "Templates").padding(.top, 6)
                    ForEach(templates) { template in
                        NavigationLink(value: template) { TemplateCard(template: template) }.buttonStyle(.plain)
                    }
                }
                if saved.isEmpty, templates.isEmpty {
                    Text("No workouts").scaledFont(15).foregroundStyle(Tokens.Colour.muted)
                }
            }
            .padding(PhoneLayout.gutter)
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("All", nil)
                ForEach(RecordingFamily.allCases, id: \.self) { chip($0.title, $0) }
            }
        }
    }

    private func chip(_ title: String, _ value: RecordingFamily?) -> some View {
        Button { family = value } label: {
            Text(title).scaledFont(14, weight: .semibold).frame(minHeight: 30)
        }
        .buttonStyle(.glass)
        .tint(family == value ? Tokens.Colour.olive : Tokens.Colour.ink)
        .accessibilityAddTraits(family == value ? .isSelected : [])
    }

    private func matches(_ name: String, _ workoutFamily: RecordingFamily) -> Bool {
        let text = search.trimmingCharacters(in: .whitespaces)
        return (family == nil || family == workoutFamily) && (text.isEmpty || name.localizedCaseInsensitiveContains(text))
    }

    /// The replaced run as the store has it now, so a pick after a conflict starts from the new revision.
    private var target: ScheduledRun? { replacing.map { model.scheduledRun(id: $0.id) ?? $0 } }

    private var canAdd: Bool { target.map(model.canEdit) ?? (model.canEditPlan && !model.isWriting(on: date)) }

    private func add(_ source: WorkoutSource) async {
        let isStored = await model.plan(PlanPick(sheet: sheet, date: date, source: source), replacing: target, openedAs: opened)
        // The banner tells about the change of the other device. A second pick wins.
        if !isStored, model.planBanner == .conflict { opened = target }
    }
}

/// One template with the totals of its default values and its strip.
private struct TemplateCard: View {
    let template: WorkoutTemplate

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            FamilyLine(family: template.family) {
                Text(template.name).displayFont(20).foregroundStyle(Tokens.Colour.ink)
            }
            WorkoutTotals(totals: template.defaultTotals)
            if !template.defaultSteps.isEmpty { WorkoutStrip(steps: template.defaultSteps, height: 14) }
        }
        .leveretCard()
        .accessibilityElement(children: .combine)
    }
}

/// The distance, the time and the load of a workout in three columns. A value that the server does not know is a dash.
struct WorkoutTotals: View {
    let totals: PlannedTotals

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        AdaptiveRow {
            Readout(value: totals.km.map { model.units.number(km: $0) } ?? "-", unit: model.units.symbol, label: "Distance")
                .frame(maxWidth: .infinity, alignment: .leading)
            Readout(value: totals.seconds.map(RunFormat.duration(seconds:)) ?? "-", label: "Time")
                .frame(maxWidth: .infinity, alignment: .leading)
            Readout(value: totals.load.map { RunFormat.fixed($0, digits: 0) } ?? "-", label: "Load")
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The parameters of a template with one stepper each, and the steps of the default values.
///
/// The server compiles each other value, so the strip, the totals and the steps show only for the default values.
private struct TemplateDetailView: View {
    let template: WorkoutTemplate
    let action: String
    let add: (WorkoutSource) async -> Void

    @Environment(LeveretPhoneModel.self) private var model
    @State private var values: [String: Double] = [:]
    @State private var isAdding = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                PlanBannerView()
                if !template.params.isEmpty {
                    VStack(spacing: 14) {
                        ForEach(template.params) { parameter in
                            Stepper {
                                AdaptiveRow(spacing: 12) {
                                    Text(parameter.label).foregroundStyle(Tokens.Colour.muted)
                                    Spacer(minLength: 0)
                                    Text(text(parameter)).fontWeight(.semibold).foregroundStyle(Tokens.Colour.ink)
                                }
                                .scaledFont(16)
                            } onIncrement: {
                                change(parameter, by: 1)
                            } onDecrement: {
                                change(parameter, by: -1)
                            }
                            .accessibilityLabel(parameter.label)
                            .accessibilityValue(text(parameter))
                        }
                    }
                    .leveretCard()
                }
                if isDefault {
                    VStack(alignment: .leading, spacing: 12) {
                        WorkoutTotals(totals: template.defaultTotals)
                        if !template.defaultSteps.isEmpty { WorkoutStrip(steps: template.defaultSteps, height: 30) }
                    }
                    .leveretCard()
                    if !template.defaultSteps.isEmpty { WorkoutStepsTable(steps: template.defaultSteps).leveretCard() }
                }
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .navigationTitle(template.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if isAdding {
                    ProgressView()
                } else {
                    Button(action) {
                        isAdding = true
                        Task {
                            await add(.template(templateId: template.id, values: current))
                            isAdding = false
                        }
                    }
                    .disabled(!model.canEditPlan)
                }
            }
        }
    }

    private var current: [String: Double] { template.defaults.merging(values) { _, chosen in chosen } }

    private var isDefault: Bool { current == template.defaults }

    private func value(_ parameter: TemplateParameter) -> Double { values[parameter.key] ?? parameter.default }

    private func change(_ parameter: TemplateParameter, by steps: Int) {
        values[parameter.key] = parameter.moved(value(parameter), by: steps)
    }

    private func text(_ parameter: TemplateParameter) -> String {
        [parameter.text(value(parameter)), parameter.unit.symbol].compactMap { $0 }.joined(separator: " ")
    }
}

/// The steps of a workout with their length and their target.
struct WorkoutStepsTable: View {
    let steps: [PreparedStep]

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let columns = hasOnlyPower ? ["Duration", "Target W"] : ["Duration", "Target"]
        CompareGrid {
            CompareHeader(name: "Step", columns: columns)
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                CompareRow(name: step.name, columns: columns, values: [length(step.end), target(step.target)], strongColumn: 0)
            }
        }
    }

    /// `true` when each target is a power range or absent, so the unit goes in the column name.
    private var hasOnlyPower: Bool {
        steps.allSatisfy { step in
            switch step.target {
            case .power, .none: true
            case .pace, .heartRate: false
            }
        }
    }

    private func target(_ target: PreparedStepTarget) -> String {
        if hasOnlyPower, case let .power(low, high) = target { return "\(RunFormat.whole(low))-\(RunFormat.whole(high))" }
        return target.text(unit: model.units) ?? "-"
    }

    private func length(_ end: PreparedStepEnd) -> String {
        switch end {
        case let .time(seconds): RunFormat.duration(seconds: seconds)
        case let .distance(meters): model.units.stepLength(meters: meters)
        case .button: "Lap"
        }
    }
}
