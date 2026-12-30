import LeveretCore
import SwiftUI
import UniformTypeIdentifiers

/// The Runs tab: every run from the local store, with the last 7 days, a search, a family filter and the FIT import.
struct RunsListView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var query = ""
    @State private var family: RecordingFamily?
    @State private var showsImporter = false
    @State private var contentWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .footnote) private var headerScale: CGFloat = 1

    var body: some View {
        let weeks = weeks
        let results = results
        let headerLayout = headerLayout(weeks)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                head
                if !model.runs.isEmpty { LastSevenDaysStrip() }
                VStack(alignment: .leading, spacing: 10) {
                    SearchField(prompt: "Search runs", text: $query)
                    familyFilter
                }
                if model.unreadableCount(.runs) > 0 {
                    UnreadableNotice(.run, model.unreadableCount(.runs))
                }
                ForEach(weeks) { week in
                    VStack(alignment: .leading, spacing: 8) {
                        WeekHeader(text: week.header, layout: headerLayout)
                        WeekCard(runs: week.runs, results: results)
                    }
                    .padding(.top, 4)
                }
                if weeks.isEmpty { emptyState }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { contentWidth = $0 }
            .padding(.horizontal, PhoneLayout.gutter)
        }
        // The scroll view already ends above the tab bar. This margin keeps the last card clear of its glass.
        .contentMargins(.bottom, 32, for: .scrollContent)
        .scrollDismissesKeyboard(.immediately)
        .leveretScreen()
        // The title is in the content, so the rows need a ground under the status bar.
        .overlay(alignment: .top) {
            Color.clear.frame(height: 0).background(Tokens.Colour.canvas, ignoresSafeAreaEdges: .top)
        }
        .refreshable { await model.refresh() }
        .navigationTitle("Runs")
        .toolbarVisibility(.hidden, for: .navigationBar)
        .fileImporter(isPresented: $showsImporter, allowedContentTypes: [UTType(filenameExtension: "fit") ?? .data]) { result in
            if case let .success(url) = result {
                Task { await model.importFit(from: url) }
            }
        }
        .runReviewDestination()
    }

    private var head: some View {
        // The sync state moves under the title when one line is too narrow for both.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) {
                title
                Spacer(minLength: 0)
                SyncBadge()
                importButton
            }
            .frame(minHeight: 48)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 14) {
                    title
                    Spacer(minLength: 0)
                    importButton
                }
                SyncBadge()
            }
        }
    }

    private var title: some View {
        Text("Runs")
            .displayFont(32)
            .tracking(-0.64)
            .lineLimit(1)
            .foregroundStyle(Tokens.Colour.ink)
            .accessibilityAddTraits(.isHeader)
    }

    private var importButton: some View {
        Button { showsImporter = true } label: {
            Image(systemName: "plus")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Tokens.Colour.ink)
                .frame(width: PhoneLayout.touchTarget, height: PhoneLayout.touchTarget)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityLabel("Import FIT")
    }

    /// The family chips. The row scrolls to the edges of the screen.
    private var familyFilter: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                filterChip(nil, title: "All")
                ForEach(RecordingFamily.allCases, id: \.self) { filterChip($0, title: $0.title) }
            }
        }
        .contentMargins(.horizontal, PhoneLayout.gutter, for: .scrollContent)
        .padding(.horizontal, -PhoneLayout.gutter)
        .padding(.vertical, -FilterChipStyle.touchMargin)
    }

    private func filterChip(_ value: RecordingFamily?, title: String) -> some View {
        Button(title) { family = value }
            .buttonStyle(FilterChipStyle(
                isSelected: family == value, fill: value?.colour ?? Tokens.Colour.selection, text: value?.textColour ?? Tokens.Colour.selectionText
            ))
            .accessibilityAddTraits(family == value ? .isSelected : [])
    }

    @ViewBuilder private var emptyState: some View {
        let text = query.trimmingCharacters(in: .whitespaces)
        if model.runs.isEmpty {
            ContentUnavailableView {
                Label("No runs", systemImage: "figure.run")
            } actions: {
                Button("Import FIT") { showsImporter = true }
            }
        } else {
            ContentUnavailableView {
                Label(text.isEmpty ? "No results" : "No results for \u{201C}\(text)\u{201D}", systemImage: "magnifyingglass")
            } actions: {
                Button("Show all runs") { (query, family) = ("", nil) }
            }
        }
    }

    private var filtered: [RunRecord] {
        let text = query.trimmingCharacters(in: .whitespaces).lowercased()
        return model.runs.filter { run in
            (family == nil || run.family == family)
                && (text.isEmpty || run.displayTitle.lowercased().contains(text) || (run.note ?? "").lowercased().contains(text))
        }
    }

    private struct Week: Identifiable {
        let id: Int
        let header: WeekHeaderText
        let runs: [RunRecord]
    }

    /// The runs grouped by week, newest first.
    private var weeks: [Week] {
        let runs = filtered
        let today = IsoDay.epochDay(model.today) ?? 0
        return WeekLabel.group(days: runs.map(\.day)).map { group in
            let weekRuns = group.indices.map { runs[$0] }
            let header = WeekHeaderText(
                weekStart: group.weekStart, today: today,
                meters: weekRuns.reduce(0) { $0 + $1.distanceM }, seconds: Double(weekRuns.reduce(0) { $0 + $1.durationSec }),
                runs: weekRuns.count, unit: model.units
            )
            return Week(id: group.weekStart, header: header, runs: weekRuns)
        }
    }

    /// The results over all runs, so a filter does not change which run holds a best.
    private var results: [String: RunResult] {
        let active = model.activePowerSource
        let history = model.fitness?.cpHistory ?? []
        return RunResult.byRun(
            model.runs.map { run in
                RunResultInput(
                    id: run.id, startedAt: run.startedAt, isTest: run.family == .test,
                    isOnActiveScale: run.isOnScale(of: active), bestPowers: run.bestPowers
                )
            },
            cpWatts: Dictionary(history.compactMap { entry in entry.leveretCpWatts.map { (entry.runId, $0) } }, uniquingKeysWith: { _, new in new })
        )
    }

    /// The one layout of all week headers: a header with a long text does not differ from its neighbours.
    private func headerLayout(_ weeks: [Week]) -> PhoneTypeScale.RowLayout {
        guard contentWidth > 0 else { return .columns }
        let widest = weeks.map { week in
            TextWidth.of(week.header.name, size: WeekHeader.nameSize * headerScale, weight: .semibold)
                + TextWidth.of(week.header.range, size: WeekHeader.detailSize * headerScale)
                + TextWidth.of(week.header.totals, size: WeekHeader.detailSize * headerScale)
        }.max() ?? 0
        let gaps = WeekHeader.nameSpacing + WeekHeader.minimumGap + 2 * WeekHeader.inset
        return PhoneTypeScale.listLayout(widestText: widest, columnCount: 1, availableWidth: contentWidth - gaps, spacing: 0, size: .large)
    }
}

/// The totals of the last 7 days and the critical power, between two rules. A cell without a value is not there.
private struct LastSevenDaysStrip: View {
    @Environment(LeveretPhoneModel.self) private var model

    private struct Cell: Identifiable {
        let label: String
        let value: String
        var unit: String?
        var spoken: String?
        /// The share of the width of the strip.
        let weight: CGFloat
        var id: String { label }
    }

    var body: some View {
        let cells = cells
        ViewThatFits(in: .horizontal) {
            WeightedColumns(weights: cells.map(\.weight)) {
                ForEach(cells) { cell in
                    let isFirst = cell.id == cells.first?.id
                    cellView(cell)
                        .padding(.leading, isFirst ? 0 : 14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(alignment: .leading) {
                            if !isFirst { Rectangle().fill(Tokens.Colour.line).frame(width: 1) }
                        }
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                ForEach(cells) { cellView($0) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 10)
        .overlay(alignment: .top) { rule }
        .overlay(alignment: .bottom) { rule }
    }

    private var rule: some View { Rectangle().fill(Tokens.Colour.line).frame(height: 1) }

    private func cellView(_ cell: Cell) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(cell.label)
                .scaledFont(10, weight: .semibold)
                .tracking(0.8)
                .textCase(.uppercase)
                .foregroundStyle(Tokens.Colour.muted)
            UnitText(value: cell.value, unit: cell.unit, size: 17)
        }
        .lineLimit(1)
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(cell.label), \(cell.spoken ?? cell.value)")
    }

    private var cells: [Cell] {
        let days = model.lastSevenDays
        let dates = Set(days.map(\.date))
        let distance = RunFormat.distance(meters: days.reduce(0) { $0 + $1.km } * 1000, unit: model.units)
        let load = PlanWeek.total(days.map(\.load))
        return [
            Cell(label: "Last 7 days", value: distance, unit: model.units.symbol, spoken: "\(distance) \(model.units.spokenName)", weight: 1.25),
            Cell(label: "Runs", value: String(model.runs.count { dates.contains($0.day) }), weight: 0.8),
            load.map { Cell(label: "Load", value: $0.text, spoken: $0.spoken, weight: 0.9) },
            model.shownCp.map { cp in
                let watts = RunFormat.whole(cp.watts)
                return Cell(
                    label: ["CP", cp.source?.title].compactMap { $0 }.joined(separator: ", "), value: watts, unit: PowerScale.watts.unit,
                    spoken: "\(watts) \(PowerScale.watts.spokenUnit)", weight: 1
                )
            },
        ].compactMap { $0 }
    }
}

/// Columns side by side that share the width by weight.
///
/// The ideal width is the width where each view fits its column, so `ViewThatFits` rejects a width that is too narrow.
private struct WeightedColumns: Layout {
    let weights: [CGFloat]

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideals = subviews.map { $0.sizeThatFits(.unspecified) }
        let unit = zip(ideals, weights).map { $0.width / $1 }.max() ?? 0
        let ideal = unit * weights.reduce(0, +)
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? ideal
        return CGSize(width: width, height: ideals.map(\.height).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let unit = bounds.width / max(weights.reduce(0, +), 1)
        var x = bounds.minX
        for (subview, weight) in zip(subviews, weights) {
            subview.place(at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(width: unit * weight, height: bounds.height))
            x += unit * weight
        }
    }
}

/// A number with its small unit on the same line.
private struct UnitText: View {
    let value: String
    var unit: String?
    var size: CGFloat = 15

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(value).scaledFont(size, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
            if let unit { Text(unit).scaledFont(12, weight: .medium).foregroundStyle(Tokens.Colour.muted) }
        }
    }
}

/// A search field that is always in view, with a button that clears the text.
private struct SearchField: View {
    let prompt: String
    @Binding var text: String
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .scaledFont(15)
                .foregroundStyle(Tokens.Colour.muted)
                .accessibilityHidden(true)
            TextField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(Tokens.Colour.muted))
                .scaledFont(15)
                .foregroundStyle(Tokens.Colour.ink)
                .focused($isFocused)
                .submitLabel(.search)
                .autocorrectionDisabled()
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .scaledFont(15)
                        .foregroundStyle(Tokens.Colour.muted)
                        .frame(width: PhoneLayout.touchTarget, height: 40)
                        .padding(.vertical, -8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -14)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(minHeight: 40)
        .background(Capsule().fill(Tokens.Colour.surface))
        .overlay(Capsule().strokeBorder(Tokens.Colour.fieldEdge, lineWidth: 1))
        .contentShape(Capsule())
        .onTapGesture { isFocused = true }
    }
}

/// A 32 pt filter chip in a touch area of 44 pt. The selected chip fills with the colour of its family.
private struct FilterChipStyle: ButtonStyle {
    static let touchMargin: CGFloat = 6
    let isSelected: Bool
    let fill: Color
    let text: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaledFont(13, weight: isSelected ? .semibold : .medium)
            .lineLimit(1)
            .foregroundStyle(isSelected ? text : Tokens.Colour.ink)
            .padding(.horizontal, isSelected ? 14 : 13)
            .padding(.vertical, 6)
            .frame(minHeight: 32)
            .background(Capsule().fill(isSelected ? fill : Tokens.Colour.surface))
            .overlay { if !isSelected { Capsule().strokeBorder(Tokens.Colour.chipEdge, lineWidth: 1) } }
            .opacity(configuration.isPressed ? 0.7 : 1)
            .padding(.vertical, Self.touchMargin)
            .contentShape(Rectangle())
    }
}

/// The name and the days of a week, with its distance, runs and time.
private struct WeekHeader: View {
    static let nameSize: CGFloat = 14
    static let detailSize: CGFloat = 13
    static let nameSpacing: CGFloat = 8
    static let minimumGap: CGFloat = 8
    static let inset: CGFloat = 4

    let text: WeekHeaderText
    let layout: PhoneTypeScale.RowLayout

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            switch layout {
            case .columns:
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    name
                    Spacer(minLength: Self.minimumGap)
                    totals
                }
                .lineLimit(1)
            case .stacked:
                VStack(alignment: .leading, spacing: 2) {
                    name
                    totals
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, Self.inset)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(text.name), \(text.range), \(text.totals)")
        .accessibilityAddTraits(.isHeader)
    }

    private var name: some View {
        // At the accessibility sizes, the name and the days do not fit on one line of a small phone.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Self.nameSpacing))
        return layout {
            Text(text.name).scaledFont(Self.nameSize, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
            Text(text.range).scaledFont(Self.detailSize).foregroundStyle(Tokens.Colour.muted)
        }
    }

    private var totals: some View {
        Text(text.totals).scaledFont(Self.detailSize).foregroundStyle(Tokens.Colour.muted)
    }
}

/// The runs of one week on one card, with a hairline between them.
private struct WeekCard: View {
    let runs: [RunRecord]
    let results: [String: RunResult]

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            ForEach(runs) { run in
                NavigationLink(value: run.id) {
                    RunRow(
                        run: run, unit: model.units, scale: model.powerScale(of: run), result: results[run.id],
                        cpSource: model.shownCp?.source ?? model.activePowerSource
                    )
                }
                .buttonStyle(RowButtonStyle())
                .overlay(alignment: .top) {
                    if run.id != runs.first?.id { Rectangle().fill(Tokens.Colour.hairline).frame(height: 1) }
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: PhoneLayout.cardRadius, style: .continuous))
        .leveretCard(padding: 0)
    }
}

private struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Tokens.Colour.hairline : .clear)
            .contentShape(Rectangle())
    }
}

/// One run: the title with its tags, the start with the result, six numbers in three lanes and the run signature.
private struct RunRow: View {
    let run: RunRecord
    let unit: DistanceUnitChoice
    let scale: PowerScale
    let result: RunResult?
    /// The power source of the critical power in the strip above the list.
    let cpSource: RecordingPowerSource?

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var firstLane: CGFloat = 78
    @ScaledMetric(relativeTo: .subheadline) private var otherLane: CGFloat = 68

    private struct Number: Identifiable {
        let id: String
        let value: String
        var unit: String?
        let spoken: String
        var level: LoadLevel?
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                TrailingLine(hasTrailing: run.family != nil || run.isRace == true) {
                    Text(run.displayTitle).scaledFont(16, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
                } trailing: {
                    RunTags(family: run.family, isRace: run.isRace == true)
                }
                TrailingLine(hasTrailing: result != nil) {
                    Text([DayText.start(run), otherSource, run.isIncomplete == true ? "Incomplete" : nil].compactMap { $0 }.joined(separator: ", "))
                        .scaledFont(13)
                        .foregroundStyle(Tokens.Colour.muted)
                } trailing: {
                    if let result { ResultPill(result: result, scale: scale) }
                }
            }
            if typeSize.isAccessibilitySize {
                stackedNumbers
            } else {
                // The lanes have one width in all rows, so all rows take the same one of these layouts.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        lanes
                        Spacer(minLength: 0)
                        RowSignatureView(signature: run.signature64)
                            .frame(minWidth: 64, idealWidth: 64, maxWidth: RowSignatureView.size.width)
                            .frame(height: RowSignatureView.size.height)
                    }
                    lanes
                    stackedNumbers
                }
            }
        }
        .padding(EdgeInsets(top: 13, leading: 14, bottom: 14, trailing: 14))
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private var lanes: some View {
        VStack(alignment: .leading, spacing: 4) {
            lane([distance, time, pace])
            // The numbers move to the left over a missing one. The load keeps its lane, under the pace.
            let measured = [power, heartRate].compactMap { $0 }
            if !measured.isEmpty || load != nil {
                lane([measured.first, measured.dropFirst().first, load])
            }
        }
    }

    private func lane(_ numbers: [Number?]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            ForEach(Array(numbers.enumerated()), id: \.offset) { index, number in
                ZStack(alignment: .leading) {
                    // The hidden digit gives an empty lane a baseline and a height.
                    Text("0").scaledFont(15, weight: .semibold).hidden()
                    if let number { numberView(number) }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(width: index == 0 ? firstLane : otherLane, alignment: .leading)
            }
        }
        .frame(minHeight: 20)
    }

    private var stackedNumbers: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(numbers) { numberView($0).fixedSize() }
        }
    }

    @ViewBuilder private func numberView(_ number: Number) -> some View {
        if let level = number.level {
            HStack(spacing: 6) {
                UnitText(value: number.value)
                LoadMeter(level: level)
            }
            .fixedSize()
        } else {
            UnitText(value: number.value, unit: number.unit)
        }
    }

    private var numbers: [Number] { [distance, time, pace, power, heartRate, load].compactMap { $0 } }

    /// The name of the power source when it is not the source of the critical power. The two scales differ.
    private var otherSource: String? {
        guard run.averagePowerW != nil else { return nil }
        let source = run.powerSource ?? .unknown
        return source.title(unless: cpSource).map { source == .unknown ? "Unknown source" : $0 }
    }

    private var distance: Number {
        let value = RunFormat.distance(meters: run.distanceM, unit: unit, digits: 2)
        return Number(id: "distance", value: value, unit: unit.symbol, spoken: "\(value) \(unit.spokenName)")
    }

    private var time: Number {
        let value = RunFormat.duration(seconds: Double(run.durationSec))
        return Number(id: "time", value: value, spoken: value)
    }

    private var pace: Number? {
        run.paceSecPerKm.map { seconds in
            let value = RunFormat.pace(secondsPerKm: seconds, unit: unit)
            return Number(id: "pace", value: value, unit: unit.paceSymbol, spoken: "\(value) \(unit.spokenPace)")
        }
    }

    private var power: Number? {
        run.averagePowerW.map { Number(id: "power", value: scale.number($0), unit: scale.unit, spoken: "\(scale.number($0)) \(scale.spokenUnit), power source \((run.powerSource ?? .unknown).title)") }
    }

    private var heartRate: Number? {
        run.averageHeartRateBpm.map { Number(id: "heartRate", value: RunFormat.whole($0), unit: "bpm", spoken: "\(RunFormat.whole($0)) beats per minute") }
    }

    private var load: Number? {
        run.loadValue.map { Number(id: "load", value: $0.text, spoken: "load \($0.spoken)", level: $0.level) }
    }

    /// The run for VoiceOver, with each number and its unit.
    private var spoken: String {
        let facts: [String?] = [
            DayText.start(run), run.displayTitle, run.isRace == true ? "Race" : nil, run.family?.title,
            result?.spoken(scale: scale), run.isIncomplete == true ? "Incomplete" : nil,
        ]
        return (facts.compactMap { $0 } + numbers.map(\.spoken)).joined(separator: ", ")
    }
}

/// A text with a tag or a pill at the end of the line. The tag moves under the text when both do not fit.
private struct TrailingLine<Leading: View, Trailing: View>: View {
    let hasTrailing: Bool
    @ViewBuilder let leading: Leading
    @ViewBuilder let trailing: Trailing

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) {
                leading.lineLimit(1)
                Spacer(minLength: hasTrailing ? 10 : 0)
                trailing
            }
            .frame(minHeight: 22)
            VStack(alignment: .leading, spacing: 4) {
                leading.fixedSize(horizontal: false, vertical: true)
                if hasTrailing { trailing }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
