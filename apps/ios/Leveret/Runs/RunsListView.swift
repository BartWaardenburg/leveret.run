import LeveretCore
import SwiftUI
import UniformTypeIdentifiers

/// The Runs tab: every run from the local store, with search, a family filter and the FIT import.
struct RunsListView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var query = ""
    @State private var family: RecordingFamily?
    @State private var showsImporter = false

    var body: some View {
        let unit = model.settings.distanceUnit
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
            ForEach(months, id: \.title) { month in
                Section {
                    RunColumnsRow(unit: unit)
                        .listRowBackground(Tokens.Colour.surface)
                        .listRowSeparator(.hidden, edges: .bottom)
                    ForEach(month.runs) { run in
                        NavigationLink(value: run.id) { RunRow(run: run, unit: unit) }
                            .listRowBackground(Tokens.Colour.surface)
                    }
                } header: {
                    HStack {
                        Text(month.title)
                        Spacer()
                        Text("\(RunFormat.distance(meters: month.runs.reduce(0) { $0 + $1.distanceM }, unit: unit, digits: 0)) \(unit.rawValue)")
                            .monospacedDigit()
                    }
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Tokens.Colour.muted)
                    .textCase(nil)
                }
            }
        }
        .listStyle(.insetGrouped)
        .leveretScreen()
        .overlay {
            if filtered.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
        .searchable(text: $query, prompt: "Search runs")
        .refreshable { await model.refresh() }
        .navigationTitle("Runs")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showsImporter = true } label: { Label("Import FIT", systemImage: "plus") }
            }
        }
        .fileImporter(isPresented: $showsImporter, allowedContentTypes: [UTType(filenameExtension: "fit") ?? .data]) { result in
            if case let .success(url) = result {
                Task { await model.importFit(from: url) }
            }
        }
        .navigationDestination(for: String.self) { runId in
            RunReviewView(runId: runId)
        }
    }

    private var filtered: [RunRecord] {
        let text = query.trimmingCharacters(in: .whitespaces).lowercased()
        return model.runs.filter { run in
            (family == nil || run.family == family)
                && (text.isEmpty || run.displayTitle.lowercased().contains(text) || (run.note ?? "").lowercased().contains(text))
        }
    }

    private struct Month {
        let title: String
        let runs: [RunRecord]
    }

    private var months: [Month] {
        let names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
        var order: [String] = []
        var groups: [String: [RunRecord]] = [:]
        for run in filtered {
            let key = String(run.day.prefix(7))
            if groups[key] == nil { order.append(key) }
            groups[key, default: []].append(run)
        }
        return order.map { key in
            let month = Int(key.suffix(2)) ?? 1
            return Month(title: "\(names[max(0, min(11, month - 1))]) \(key.prefix(4))", runs: groups[key] ?? [])
        }
    }

    private func filterPill(_ value: RecordingFamily?, title: String) -> some View {
        Button(title) { family = value }
            .font(.system(size: 14, weight: .semibold))
            .buttonStyle(FilterPillStyle(isSelected: family == value, colour: value?.colour ?? Tokens.Colour.deepOlive))
            .accessibilityAddTraits(family == value ? .isSelected : [])
    }
}

/// The measures that the run rows and their column headers share.
private enum RunLayout {
    static let day: CGFloat = 30
    /// The width of the disclosure arrow of a link row with its space.
    static let disclosure: CGFloat = 20
}

/// The column headers above the runs of a month.
private struct RunColumnsRow: View {
    let unit: DistanceUnitChoice

    var body: some View {
        EqualColumns(texts: [unit.rawValue, "Time", "/\(unit.rawValue)", "W"]) { _, text in ColumnLabel(text: text) }
            .padding(.leading, RunLayout.day + 12)
            .padding(.trailing, RunLayout.disclosure)
            .accessibilityHidden(true)
    }
}

/// One run: the day, the title, tabular numbers, and the family badge in a fixed right column.
private struct RunRow: View {
    let run: RunRecord
    let unit: DistanceUnitChoice

    var body: some View {
        HStack(spacing: 12) {
            VStack(spacing: 0) {
                Text(run.day.suffix(2).replacingOccurrences(of: "^0", with: "", options: .regularExpression))
                    .font(.system(size: 18, weight: .semibold).monospacedDigit())
                Text(IsoDay.epochDay(run.day).map(DayText.weekday) ?? "")
                    .font(.system(size: 11))
                    .foregroundStyle(Tokens.Colour.muted)
            }
            .frame(width: RunLayout.day)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text(run.displayTitle)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Tokens.Colour.ink)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    FamilyPill(family: run.family)
                }
                EqualColumns(texts: [
                    RunFormat.distance(meters: run.distanceM, unit: unit),
                    RunFormat.duration(seconds: Double(run.durationSec)),
                    run.paceSecPerKm.map { RunFormat.pace(secondsPerKm: $0, unit: unit) } ?? "-",
                    run.averagePowerW.map { "\(Int($0))" } ?? "-",
                ]) { _, text in
                    Text(text)
                        .font(.system(size: 13).monospacedDigit())
                        .foregroundStyle(Tokens.Colour.ink)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    /// The run for VoiceOver, with the units that the column headers show.
    private var spoken: String {
        [
            DayText.short(run.day),
            run.displayTitle,
            run.family?.title,
            "\(RunFormat.distance(meters: run.distanceM, unit: unit)) \(unit.rawValue)",
            RunFormat.duration(seconds: Double(run.durationSec)),
            run.paceSecPerKm.map { "\(RunFormat.pace(secondsPerKm: $0, unit: unit)) per \(unit.rawValue)" },
            run.averagePowerW.map { "\(Int($0)) watts" },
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
    }
}
