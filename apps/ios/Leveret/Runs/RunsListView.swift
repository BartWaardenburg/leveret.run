import LeveretCore
import SwiftUI
import UniformTypeIdentifiers

/// The Runs tab: every run from the local store, with search, a family filter and the FIT import.
struct RunsListView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var query = ""
    @State private var family: RecordingFamily?
    @State private var showsImporter = false
    @State private var rowWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .subheadline) private var valueSize: CGFloat = 15
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let unit = model.units
        let layout = rowLayout
        List {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    GlassEffectContainer(spacing: 8) {
                        HStack(spacing: 8) {
                            filterPill(nil, title: "All")
                            ForEach(RecordingFamily.allCases, id: \.self) { value in
                                filterPill(value, title: value.title)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
                .listRowInsets(EdgeInsets(top: 4, leading: PhoneLayout.gutter, bottom: 4, trailing: PhoneLayout.gutter))
                .listRowBackground(Color.clear)
            }
            if model.unreadableCount(.runs) > 0 {
                UnreadableNotice(.run, model.unreadableCount(.runs)).listRowBackground(Color.clear)
            }
            ForEach(weeks, id: \.start) { week in
                Section {
                    if layout == .columns {
                        RunColumnsRow(unit: unit, powerUnit: powerUnit)
                            .listRowBackground(Tokens.Colour.surface)
                            .listRowSeparator(.hidden, edges: .bottom)
                    }
                    ForEach(week.runs) { run in
                        NavigationLink(value: run.id) {
                            RunRow(run: run, unit: unit, scale: model.powerScale(of: run), powerUnit: powerUnit)
                                .environment(\.fittedRowLayout, layout)
                                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { rowWidth = $0 }
                        }
                        .navigationLinkIndicatorVisibility(.hidden)
                        .listRowBackground(Tokens.Colour.surface)
                    }
                } header: {
                    WeekHeader(title: week.title, runs: week.runs, unit: unit)
                }
            }
        }
        .listStyle(.insetGrouped)
        .leveretScreen()
        .overlay {
            if filtered.isEmpty {
                if query.trimmingCharacters(in: .whitespaces).isEmpty {
                    ContentUnavailableView {
                        Label("No runs", systemImage: "figure.run")
                    } actions: {
                        Button("Import FIT") { showsImporter = true }
                    }
                } else {
                    ContentUnavailableView("No results for \u{201C}\(query)\u{201D}", systemImage: "magnifyingglass")
                }
            }
        }
        .searchable(text: $query, prompt: "Search runs")
        .refreshable { await model.refresh() }
        .navigationTitle("Runs")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { SyncBadge() }.sharedBackgroundVisibility(.hidden)
            ToolbarItem(placement: .topBarTrailing) {
                Button { showsImporter = true } label: { Label("Import FIT", systemImage: "plus") }
            }
        }
        .fileImporter(isPresented: $showsImporter, allowedContentTypes: [UTType(filenameExtension: "fit") ?? .data]) { result in
            if case let .success(url) = result {
                Task { await model.importFit(from: url) }
            }
        }
        .runReviewDestination()
    }

    /// The unit in the head of the power column: percent when a run has a critical power for it, else watts.
    private var powerUnit: String { model.runs.map { model.powerScale(of: $0).unit }.first { $0 != PowerScale.watts.unit } ?? PowerScale.watts.unit }

    /// The layout of all rows and of their column headers, so a header never stands above stacked values.
    private var rowLayout: PhoneTypeScale.RowLayout {
        // Digits have one width, so texts with the same pattern have the same width.
        let patterns = Set(model.runs.flatMap { RunRow.values($0, unit: model.units, scale: model.powerScale(of: $0), powerUnit: powerUnit) }.map { text in
            String(text.map { $0.isNumber ? "0" : $0 })
        })
        let labels = RunRow.labels(model.units, powerUnit: powerUnit).map { TextWidth.of($0, size: valueSize * 0.8, weight: .medium) }
        let values = patterns.map { TextWidth.of($0, size: valueSize, weight: .medium) }
        let available = rowWidth > 0 ? rowWidth - RunSignatureLayout.width - RunSignatureLayout.spacing : .infinity
        return PhoneTypeScale.listLayout(
            widestText: (labels + values).max() ?? 0, columnCount: labels.count, availableWidth: available,
            spacing: EqualColumnsLayout.spacing, size: typeSize.phoneTextSize
        )
    }

    private var filtered: [RunRecord] {
        let text = query.trimmingCharacters(in: .whitespaces).lowercased()
        return model.runs.filter { run in
            (family == nil || run.family == family)
                && (text.isEmpty || run.displayTitle.lowercased().contains(text) || (run.note ?? "").lowercased().contains(text))
        }
    }

    private struct Week {
        let start: Int
        let title: String
        let runs: [RunRecord]
    }

    /// The runs grouped by week, newest first, as the Runs feed in Paper shows them.
    private var weeks: [Week] {
        let runs = filtered
        let today = IsoDay.epochDay(model.today) ?? 0
        return WeekLabel.group(days: runs.map(\.day)).map { group in
            Week(start: group.weekStart, title: WeekLabel.feedTitle(weekStart: group.weekStart, today: today), runs: group.indices.map { runs[$0] })
        }
    }

    private func filterPill(_ value: RecordingFamily?, title: String) -> some View {
        Button(title) { family = value }
            .scaledFont(14, weight: .semibold)
            .buttonStyle(FilterPillStyle(isSelected: family == value, colour: value?.colour ?? Tokens.Colour.deepOlive))
            .accessibilityAddTraits(family == value ? .isSelected : [])
    }
}

/// The title of a week with its distance, the number of runs and the total time.
private struct WeekHeader: View {
    let title: String
    let runs: [RunRecord]
    let unit: DistanceUnitChoice

    var body: some View {
        let meters = runs.reduce(0) { $0 + $1.distanceM }
        let seconds = runs.reduce(0) { $0 + $1.durationSec }
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(title).foregroundStyle(Tokens.Colour.ink)
                Text(unit.text(meters: meters))
                Spacer()
                Text(runs.count == 1 ? "1 run" : "\(runs.count) runs")
                Text(RunFormat.hoursMinutes(seconds: Double(seconds)))
            }
            .lineLimit(1)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(Tokens.Colour.ink)
                FactLine(
                    unit.text(meters: meters),
                    runs.count == 1 ? "1 run" : "\(runs.count) runs",
                    RunFormat.hoursMinutes(seconds: Double(seconds))
                )
            }
        }
        .scaledFont(13, weight: .semibold)
        .foregroundStyle(Tokens.Colour.muted)
        .textCase(nil)
        .accessibilityElement(children: .combine)
    }
}

/// The column headers above the runs of a week.
private struct RunColumnsRow: View {
    let unit: DistanceUnitChoice
    let powerUnit: String

    var body: some View {
        EqualColumnHeaders(labels: RunRow.labels(unit, powerUnit: powerUnit))
            .padding(.trailing, RunSignatureLayout.width + RunSignatureLayout.spacing)
    }
}

/// The width of the run signature next to the numbers of a run row.
private enum RunSignatureLayout {
    static let width: CGFloat = 96
    static let spacing: CGFloat = 12
}

/// One run: the title with the family badge, the start, tabular numbers and the run signature.
private struct RunRow: View {
    let run: RunRecord
    let unit: DistanceUnitChoice
    let scale: PowerScale
    /// The unit in the head of the power column.
    let powerUnit: String

    @Environment(\.dynamicTypeSize) private var typeSize

    static func labels(_ unit: DistanceUnitChoice, powerUnit: String) -> [String] {
        [unit.columnName, "Time", powerUnit]
    }

    /// The numbers of a run. A power in another unit than the head of its column carries its unit.
    static func values(_ run: RunRecord, unit: DistanceUnitChoice, scale: PowerScale, powerUnit: String) -> [String] {
        [
            RunFormat.distance(meters: run.distanceM, unit: unit, digits: 2),
            RunFormat.duration(seconds: Double(run.durationSec)),
            run.averagePowerW.map { scale.unit == powerUnit ? scale.number($0) : scale.text(scale.number($0)) } ?? "-",
        ]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            FamilyLine(family: run.family, isRace: run.isRace == true) { title }
            FactLine([DayText.start(run)] + (run.isIncomplete == true ? ["Incomplete"] : []))
                .scaledFont(13)
                .foregroundStyle(Tokens.Colour.muted)
            HStack(alignment: .center, spacing: RunSignatureLayout.spacing) {
                EqualColumns(texts: Self.values(run, unit: unit, scale: scale, powerUnit: powerUnit), labels: Self.labels(unit, powerUnit: powerUnit)) { _, text in
                    Text(text)
                        .scaledFont(15, weight: .medium)
                        .foregroundStyle(Tokens.Colour.ink)
                }
                if !typeSize.isAccessibilitySize {
                    RunSignatureView(signature: run.signature64)
                        .frame(width: RunSignatureLayout.width, height: 22)
                        .accessibilityHidden(true)
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private var title: some View {
        Text(run.displayTitle)
            .scaledFont(16, weight: .semibold)
            .foregroundStyle(Tokens.Colour.ink)
    }

    /// The run for VoiceOver, with the units that the column headers show.
    private var spoken: String {
        [
            DayText.start(run),
            run.displayTitle,
            run.isRace == true ? "Race" : nil,
            run.family?.title,
            "\(RunFormat.distance(meters: run.distanceM, unit: unit, digits: 2)) \(unit.spokenName)",
            RunFormat.duration(seconds: Double(run.durationSec)),
            run.averagePowerW.map { "\(scale.number($0)) \(scale.spokenUnit)" },
            run.isIncomplete == true ? "Incomplete" : nil,
        ].compactMap { $0 }.joined(separator: ", ")
    }
}

/// A glass filter pill. The selected pill fills with the colour of its family.
private struct FilterPillStyle: ButtonStyle {
    let isSelected: Bool
    let colour: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .foregroundStyle(isSelected ? Tokens.Colour.surface : Tokens.Colour.ink)
            .glassEffect(isSelected ? .regular.tint(colour).interactive() : .regular.interactive(), in: .capsule)
            .opacity(configuration.isPressed ? 0.8 : 1)
            .frame(minHeight: PhoneLayout.touchTarget)
            .contentShape(Rectangle())
    }
}
