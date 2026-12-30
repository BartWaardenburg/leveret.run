import Charts
import LeveretCore
import SwiftUI

extension View {
    /// Opens the review of a run for a link with the identifier of the run.
    ///
    /// Put it on the root view of a `NavigationStack`. SwiftUI ignores a destination on a view that
    /// a link without a value pushed, and then opens the wrong screen.
    func runReviewDestination() -> some View {
        navigationDestination(for: String.self) { RunReviewView(runId: $0) }
    }
}

/// The review of one run: the header, 3 main numbers, the route by step, the workout strip over the power and
/// heart rate chart, the planned against the done reps, and the edit and delete actions.
struct RunReviewView: View {
    let runId: String

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var detail: RunDetail?
    @State private var isLoading = true
    @State private var editing = false
    @State private var confirmsDelete = false
    @State private var trimming: RunDetail?
    /// The selected point. The body does not read its index, so a scrub draws only the marks again.
    @State private var scrub = MapScrub()
    @State private var map = Memo<MapKey, RouteMapContent>()

    /// What the map of the run follows from.
    private struct MapKey: Equatable {
        let run: RunRecord
        let detail: RunDetail
        let steps: [RunStepResult]
        let scale: PowerScale
        let zoneBoundariesPct: [Double]
    }

    var body: some View {
        Group {
            if let run = model.run(id: runId) {
                content(run)
            } else {
                ContentUnavailableView("Run removed", systemImage: "figure.run")
            }
        }
        .task(id: model.run(id: runId)) {
            isLoading = true
            let current = await model.detail(for: runId)
            // A changed run starts this task again, and the new task gives the state.
            guard !Task.isCancelled else { return }
            detail = current
            isLoading = false
        }
    }

    /// The samples that belong to the summary `run`. After an edit without a change of the samples, they stay on the
    /// screen while the phone reads the detail again.
    private func shownDetail(_ run: RunRecord) -> RunDetail? {
        detail.flatMap { $0.run.measured == run.measured ? $0 : nil }
    }

    private var recording: DownloadItem { .recording(runId: runId) }

    private func content(_ run: RunRecord) -> some View {
        let detail = shownDetail(run)
        let steps = detail.map(model.stepResults(for:)) ?? []
        let scale = model.powerScale(of: run)
        return ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                header(run, trim: detail?.trim, planned: detail?.planned)
                ReadoutGrid(rows: readouts(run, steps: steps)).leveretCard()

                if let planned = detail?.planned?.totals, planned.km != nil || planned.seconds != nil || planned.load != nil {
                    PlannedAndDone(planned: planned, run: run)
                }
                if let effect = detail.flatMap(model.predictionEffect(of:)) { PredictionEffectCard(effect: effect) }
                if let detail {
                    let map = mapContent(run, detail, steps: steps, scale: scale)
                    if map.track.line.count > 1 { RouteMapCard(content: map, scrub: scrub).frame(height: 220) }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Workout, power and HR")
                        ScrubReadout(run: run, track: map.track, scale: scale, scrub: scrub)
                        ReviewChart(detail: detail, steps: steps, scale: scale, track: map.track, scrub: scrub)
                        FlowLegend {
                            if detail.columns.powerW.contains(where: { $0 != nil }) { legend(Tokens.Colour.olive, "Power \(scale.unit)") }
                            if detail.columns.heartRateBpm.contains(where: { $0 != nil }) { legend(Tokens.Colour.deepHeather, "HR bpm") }
                            if steps.contains(where: { $0.plannedPowerRange != nil }) {
                                legend(Tokens.Colour.olive.opacity(0.2), "Target")
                            }
                        }
                    }
                    .leveretCard()
                    .background { ScrubHaptics(scrub: scrub, track: map.track, unit: model.units, steps: steps) }
                    .onChange(of: map.track) { scrub.index = nil }
                    if steps.contains(where: { $0.isLap == true }) {
                        LapBreakdown(laps: steps, scale: scale)
                    } else if steps.contains(where: \.isRep) {
                        RepBreakdown(steps: steps, scale: scale)
                    }
                } else if isLoading {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 120)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Label("Samples not on this iPhone", systemImage: "icloud.slash")
                            .scaledFont(15)
                            .foregroundStyle(Tokens.Colour.muted)
                        GlassPill("Download samples", systemImage: "arrow.down.circle") {
                            isLoading = true
                            Task {
                                self.detail = await model.detail(for: runId)
                                isLoading = false
                            }
                        }
                    }
                    .leveretCard()
                }

                details(run)
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .safeAreaInset(edge: .bottom) { if model.downloadState(recording) != nil { downloadBar } }
        .navigationTitle(run.displayTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Edit run", systemImage: "pencil") { editing = true }
                    Button("Trim run", systemImage: "timeline.selection") { trimming = detail }
                        .disabled(detail == nil)
                    if model.canDownload, model.downloadState(recording) == nil {
                        Button("Export original", systemImage: "square.and.arrow.down") { model.startDownload(recording) }
                    }
                    Button("Delete run", systemImage: "trash", role: .destructive) { confirmsDelete = true }
                } label: {
                    Label("Run actions", systemImage: "ellipsis")
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                }
                .confirmationDialog("Delete \(run.displayTitle)?", isPresented: $confirmsDelete, titleVisibility: .visible) {
                    Button("Delete run", role: .destructive) {
                        Task { if await model.deleteRun(id: run.id) { dismiss() } }
                    }
                }
            }
        }
        .sheet(isPresented: $editing) { RunEditSheet(run: run) }
        .sheet(item: $trimming) { trimmed in RunTrimSheet(detail: trimmed) }
    }

    /// The download of the original file, above the tab bar, so it shows at each scroll position.
    private var downloadBar: some View {
        HStack(alignment: .top, spacing: 12) {
            DownloadRow(item: recording, title: "Original recording").frame(maxWidth: .infinity, alignment: .leading)
            if case .running = model.downloadState(recording) {} else {
                Button("Close", systemImage: "xmark") { model.cancelDownload(recording) }
                    .labelStyle(.iconOnly)
                    .tint(Tokens.Colour.muted)
                    .accessibilityLabel("Close the download")
            }
        }
        .leveretCard()
        .padding(.horizontal, PhoneLayout.gutter)
        .padding(.bottom, 8)
    }

    /// The main numbers of a run. A run with work targets also has the values of its reps.
    private func readouts(_ run: RunRecord, steps: [RunStepResult]) -> [[Readout]] {
        let (unit, scale) = (model.units, model.powerScale(of: run))
        let pace = Readout(value: run.paceSecPerKm.map { RunFormat.pace(secondsPerKm: $0, unit: unit) } ?? "-", unit: unit.paceSymbol, label: "Pace")
        let power = run.averagePowerW.map { Readout(value: scale.number($0), unit: scale.unit, label: "Avg power") }
        var second = [power, pace].compactMap(\.self)
        if let share = workShare(steps) {
            second = [
                Readout(value: RunFormat.fixed(share * 100, digits: 0), unit: "%", label: "In target"),
                repPower(steps).map { Readout(value: scale.number($0), unit: scale.unit, label: "Rep power") }, power ?? pace,
            ].compactMap(\.self)
        }
        return [
            [
                Readout(value: RunFormat.distance(meters: run.distanceM, unit: unit, digits: 2), unit: unit.symbol, label: "Distance"),
                Readout(value: RunFormat.duration(seconds: Double(run.durationSec)), label: "Time"),
                Readout(value: run.loadValue?.text ?? "-", label: "Load"),
            ],
            second,
        ]
    }

    private func header(_ run: RunRecord, trim: RunTrimRange?, planned: PlannedForRun?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    badges(run)
                    startText
                }
                VStack(alignment: .leading, spacing: 6) {
                    badges(run)
                    startText
                }
            }
            Text(run.displayTitle)
                .displayFont(30)
                .foregroundStyle(Tokens.Colour.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let planned { PlannedLine(planned: planned) }
            RunSignatureView(signature: run.signature64).frame(height: 36)
            if let trim {
                Label("Trimmed to \(RunFormat.duration(seconds: Double(trim.startSec))) to \(RunFormat.duration(seconds: Double(trim.endSec)))", systemImage: "timeline.selection")
                    .scaledFont(13)
                    .foregroundStyle(Tokens.Colour.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func badges(_ run: RunRecord) -> some View {
        HStack(spacing: 6) {
            FamilyPill(family: run.family)
            if run.isRace == true { RaceBadge() }
        }
    }

    private var startText: some View {
        let run = model.run(id: runId)
        return FactLine([run.map(DayText.start) ?? ""] + (run?.isIncomplete == true ? ["Incomplete"] : []))
            .scaledFont(14)
            .foregroundStyle(Tokens.Colour.muted)
    }

    /// The share of the work time in the target, from 0 to 1, or `nil` for a run without work steps with a target.
    private func workShare(_ steps: [RunStepResult]) -> Double? {
        RunStepResult.inTargetShare(steps)
    }

    /// The mean power of the work steps, weighted by their time.
    private func repPower(_ steps: [RunStepResult]) -> Double? {
        let work = steps.filter { $0.isRep && $0.averagePowerW != nil && $0.actualDurationSec > 0 }
        let seconds = work.reduce(0) { $0 + Double($1.actualDurationSec) }
        guard seconds > 0 else { return nil }
        return work.reduce(0) { $0 + ($1.averagePowerW ?? 0) * Double($1.actualDurationSec) } / seconds
    }

    private func details(_ run: RunRecord) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Details")
            detailRow("Effort", run.effort.map { "\($0) \(CheckInSheet.effortName($0))" })
            detailRow("Shoe", model.shoe(id: run.shoeId)?.name)
            detailRow("Surface", run.surface?.title)
            if run.averagePowerW?.isFinite == true { detailRow("Power source", run.powerSource?.title) }
            detailRow("Heart rate", run.averageHeartRateBpm.map { "\(RunFormat.whole($0)) bpm avg" })
            detailRow("Climb", run.elevationGainM.map { "\(RunFormat.whole($0)) m" })
            detailRow("Decoupling", run.decouplingPct.map { "\(RunFormat.shown($0, digits: 1)) %" })
            detailRow("Efficiency", run.efficiencyWPerBpm.map { "\(RunFormat.fixed($0, digits: 2)) W/bpm" })
            if let note = run.note, !note.isEmpty {
                Text(note).scaledFont(15).foregroundStyle(Tokens.Colour.ink).padding(.top, 4)
            }
        }
        .leveretCard()
    }

    @ViewBuilder
    private func detailRow(_ label: String, _ value: String?) -> some View {
        if let value {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    Text(label).foregroundStyle(Tokens.Colour.muted)
                    Spacer()
                    Text(value).foregroundStyle(Tokens.Colour.ink).lineLimit(1)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).foregroundStyle(Tokens.Colour.muted)
                    Text(value).foregroundStyle(Tokens.Colour.ink)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scaledFont(15)
            .accessibilityElement(children: .combine)
        }
    }

    private func legend(_ colour: Color, _ title: String) -> some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 1.5).fill(colour).frame(width: 12, height: 3)
            Text(title).scaledFont(12).foregroundStyle(Tokens.Colour.muted)
        }
    }

    private func mapContent(_ run: RunRecord, _ detail: RunDetail, steps: [RunStepResult], scale: PowerScale) -> RouteMapContent {
        let zones = model.settings.zoneBoundariesPct ?? SettingsRecord.defaultZoneBoundariesPct
        return map.value(for: MapKey(run: run, detail: detail, steps: steps, scale: scale, zoneBoundariesPct: zones)) {
            RouteMapContent(
                run: run, track: detail.columns.track, planned: detail.planned?.route.map { RoutePolyline.decode($0.polyline) } ?? [],
                steps: steps, scale: scale, zoneBoundariesPct: zones
            )
        }
    }
}

/// The time, the power, the pace and the heart rate at the selected point, or the averages of the run without one.
private struct ScrubReadout: View {
    let run: RunRecord
    let track: RouteTrack
    let scale: PowerScale
    let scrub: MapScrub

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var paces = Memo<RouteTrack, [Double?]>()

    private struct Cell {
        let label: String
        let value: String
        var unit: String?
        var spokenUnit = ""
    }

    var body: some View {
        let index = scrub.index(in: track)
        let cells = cells(index)
        // The columns keep their places while the values change. Large text gets one row for each value.
        let columns = Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .topLeading), count: typeSize.isAccessibilitySize ? 1 : 4)
        LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
            ForEach(cells, id: \.label) { cell in
                VStack(alignment: .leading, spacing: 2) {
                    Text(cell.label)
                        .scaledFont(10, weight: .medium)
                        .tracking(0.8)
                        .textCase(.uppercase)
                        .foregroundStyle(Tokens.Colour.muted)
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text(cell.value).scaledFont(17, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
                        if let unit = cell.unit { Text(unit).scaledFont(12).foregroundStyle(Tokens.Colour.muted) }
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(index == nil ? "Run averages" : "Selected point")
        .accessibilityValue(cells.map { "\($0.label) \($0.value) \($0.spokenUnit)" }.joined(separator: ", "))
        .scrubAdjustable(scrub, track: track)
    }

    private func cells(_ index: Int?) -> [Cell] {
        let power = index.map { track.powerW[$0] } ?? run.averagePowerW
        let pace = index.map { paces.value(for: track) { track.paces }[$0] } ?? run.paceSecPerKm
        let heart = index.map { track.heartRateBpm[$0] } ?? run.averageHeartRateBpm
        let unit = model.units
        return [
            Cell(label: "Time", value: RunFormat.duration(seconds: index.map { track.elapsedSec[$0] } ?? Double(run.durationSec))),
            Cell(label: "Power", value: power.map(scale.number) ?? "-", unit: scale.unit, spokenUnit: scale.spokenUnit),
            Cell(
                label: "Pace", value: pace.map { RunFormat.pace(secondsPerKm: $0, unit: unit) } ?? "-", unit: unit.paceSymbol,
                spokenUnit: unit.spokenPace
            ),
            Cell(label: "Heart", value: heart.map(RunFormat.whole) ?? "-", unit: "bpm", spokenUnit: "beats per minute"),
        ]
    }
}

/// The plan of a run: the family, the workout and the route.
private struct PlannedLine: View {
    let planned: PlannedForRun

    var body: some View {
        AdaptiveRow(spacing: 12) {
            FamilyPill(family: planned.workout.family)
            Text(planned.workout.name).foregroundStyle(Tokens.Colour.ink)
            if let route = planned.route { Text(route.name).foregroundStyle(Tokens.Colour.muted) }
        }
        .scaledFont(14, weight: .medium)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(["Planned", planned.workout.name, planned.route?.name].compactMap { $0 }.joined(separator: ", "))
    }
}

/// The distance, the time and the load of the plan and of the run, for each measure that the plan has.
private struct PlannedAndDone: View {
    let planned: PlannedTotals
    let run: RunRecord

    @Environment(LeveretPhoneModel.self) private var model

    private static let columns = ["Planned", "Done", "Change"]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Planned and done")
            CompareGrid {
                CompareHeader(name: "Measure", columns: Self.columns)
                if let km = planned.km {
                    number("Distance, \(model.units.symbol)", model.units.value(km: km), model.units.value(km: run.distanceM / 1000), digits: 1)
                }
                if let seconds = planned.seconds { time(seconds) }
                if let load = planned.load { number("Load", load, run.load, digits: 0, isEstimate: run.isEstimatedLoad) }
            }
        }
        .leveretCard()
    }

    private func number(_ name: String, _ planned: Double, _ done: Double?, digits: Int, isEstimate: Bool = false) -> CompareRow {
        let mark = isEstimate ? "~" : ""
        let texts = [
            RunFormat.fixed(planned, digits: digits), done.map { mark + RunFormat.fixed($0, digits: digits) } ?? "-",
            done.map { mark + PlanAdaptationModel.shownChange(from: planned, to: $0, digits: digits) } ?? "-",
        ]
        return CompareRow(name: name, columns: Self.columns, values: texts, strongColumn: 1)
    }

    private func time(_ planned: Double) -> CompareRow {
        let done = Double(run.durationSec)
        return CompareRow(
            name: "Time", columns: Self.columns,
            values: [RunFormat.duration(seconds: planned), RunFormat.duration(seconds: done), RunFormat.durationChange(from: planned, to: done)],
            strongColumn: 1
        )
    }
}

/// The predicted time before and after the run.
private struct PredictionEffectCard: View {
    let effect: PredictionEffect

    @Environment(LeveretPhoneModel.self) private var model

    private static let columns = ["Before", "After", "Change"]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Prediction")
            CompareGrid {
                CompareHeader(name: "Distance", columns: Self.columns)
                CompareRow(
                    name: RaceDistance.name(meters: effect.distanceM, unit: model.units),
                    columns: Self.columns,
                    values: [
                        RunFormat.duration(seconds: effect.beforeSeconds), RunFormat.duration(seconds: effect.afterSeconds),
                        RunFormat.durationChange(from: effect.beforeSeconds, to: effect.afterSeconds),
                    ],
                    strongColumn: 1
                )
            }
        }
        .leveretCard()
    }
}

/// The power over the heart rate, each in its own lane with its own axis values, on one time axis.
///
/// The workout strip stands above the lanes. The tint of each work step runs through both lanes, and its power
/// target is a band in the power lane.
private struct ReviewChart: View {
    let detail: RunDetail
    let steps: [RunStepResult]
    let scale: PowerScale
    let track: RouteTrack
    let scrub: MapScrub

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var selection = Selection()
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11
    @State private var chartWidth: CGFloat = 0

    /// The minute under the finger. SwiftUI does not observe it, so a scrub does not build the chart again.
    @MainActor private final class Selection {
        var minute: Double?
    }

    private struct Sample: Identifiable {
        let id: Int
        let minute: Double
        let power: Double?
        let heart: Double?
    }

    /// One value on the shared vertical axis, with the text and the colour of its lane.
    private struct AxisEntry {
        let position: Double
        let text: String
        let colour: Color
    }

    var body: some View {
        let samples = Self.samples(detail, scale: scale)
        let isLarge = typeSize.isAccessibilitySize
        let powers = samples.compactMap(\.power)
        let hearts = samples.compactMap(\.heart)
        let targets = steps.filter { $0.kind == .work }.compactMap(\.plannedPowerRange?.upperBound).map(scale.value)
        let power = ChartLane(
            values: powers.isEmpty ? [] : powers + targets, band: hearts.isEmpty ? 0...0.92 : 0.46...0.92,
            floor: 0, minimumTicks: isLarge ? 2 : 3
        )
        let heart = ChartLane(values: hearts, band: power == nil ? 0...0.92 : 0...0.34)
        // The plot grows with the text, so the heart rate lane has place for 2 labels and the lanes stay one label apart.
        let plotHeight = max(isLarge ? 290 : 214, labelHeight * 8.5)
        let ticks = ChartLane.ticks(lower: heart, upper: power, plotHeight: plotHeight, labelHeight: labelHeight)
        let entries = Self.entries(heart, ticks.lower, colour: Tokens.Colour.deepHeather)
            + Self.entries(power, ticks.upper, colour: Tokens.Colour.olive)
        let end = max(samples.last?.minute ?? 1, 1)
        Chart {
            ForEach(steps) { step in
                if step.isRep {
                    RectangleMark(
                        xStart: .value("Start", Double(step.startedAtSec) / 60), xEnd: .value("End", Double(step.endedAtSec) / 60),
                        yStart: .value("Bottom", 0.0), yEnd: .value("Top", 1.0)
                    )
                    .foregroundStyle(step.kind.colour.opacity(0.07))
                }
                if let power, let range = step.plannedPowerRange, step.kind == .work {
                    RectangleMark(
                        xStart: .value("Start", Double(step.startedAtSec) / 60),
                        xEnd: .value("End", Double(step.endedAtSec) / 60),
                        yStart: .value("Low", power.position(scale.value(range.lowerBound))),
                        yEnd: .value("High", power.position(scale.value(range.upperBound)))
                    )
                    .foregroundStyle(Tokens.Colour.olive.opacity(0.2))
                }
            }
            ForEach(samples) { sample in
                if let power, let watts = sample.power {
                    AreaMark(
                        x: .value("Minute", sample.minute),
                        yStart: .value("Zero", power.position(0)), yEnd: .value("Power", power.position(watts))
                    )
                    .foregroundStyle(LinearGradient(colors: [Tokens.Colour.olive.opacity(0.18), .clear], startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Minute", sample.minute), y: .value("Power", power.position(watts)), series: .value("Series", "Power"))
                        .foregroundStyle(Tokens.Colour.olive)
                        .lineStyle(StrokeStyle(lineWidth: 1.4))
                }
                if let heart, let beats = sample.heart {
                    LineMark(x: .value("Minute", sample.minute), y: .value("Heart rate", heart.position(beats)), series: .value("Series", "Heart rate"))
                        .foregroundStyle(Tokens.Colour.deepHeather)
                        .lineStyle(StrokeStyle(lineWidth: 1.4))
                }
            }
        }
        .chartXScale(domain: 0...end)
        .chartYScale(domain: 0...1)
        .chartXSelection(value: Binding { selection.minute } set: { minute in
            selection.minute = minute
            scrub.index = minute.flatMap { track.index(nearestElapsed: $0 * 60) }
        })
        .chartOverlay { proxy in
            GeometryReader { geometry in
                if let anchor = proxy.plotFrame {
                    let plot = geometry[anchor]
                    strip(proxy: proxy, plot: plot)
                        .frame(width: geometry.size.width, height: 16)
                        .position(x: geometry.size.width / 2, y: plot.minY - 14)
                    // At the accessibility sizes the legend under the chart names the lanes.
                    if !isLarge {
                        if let power { laneTitle("Power \(scale.unit)", colour: Tokens.Colour.olive, above: power, plot: plot) }
                        if let heart { laneTitle("HR bpm", colour: Tokens.Colour.deepHeather, above: heart, plot: plot) }
                    }
                    ChartScrub(track: track, scrub: scrub, plot: plot, end: end, lanes: [
                        power.map { lane in samples.compactMap { sample in sample.power.map { (sample.minute, lane.position($0)) } } },
                        heart.map { lane in samples.compactMap { sample in sample.heart.map { (sample.minute, lane.position($0)) } } },
                    ].compactMap(\.self))
                }
            }
        }
        .padding(.top, steps.isEmpty ? 0 : 26)
        .chartXAxis {
            let labels = minuteLabels(end: end, axisWidth: entries.map { TextWidth.of($0.text, size: labelSize) }.max() ?? 0)
            AxisMarks(values: labels.map(\.minute)) { value in
                AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                AxisValueLabel(anchor: labels[value.index].anchor.unitPoint) {
                    Text("\(RunFormat.whole(labels[value.index].minute)) min").scaledFont(11).lineLimit(1).fixedSize()
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: entries.map(\.position)) { value in
                AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                AxisValueLabel {
                    Text(entries[value.index].text).scaledFont(11).foregroundStyle(entries[value.index].colour)
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { chartWidth = $0 }
        .frame(height: plotHeight + labelHeight + 12 + (steps.isEmpty ? 0 : 26))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.spoken(power: powers, unit: scale.spokenUnit, heart: hearts))
    }

    /// The height of one axis label with the space to the next label.
    private var labelHeight: CGFloat { labelSize * 1.3 }

    private static func entries(_ lane: ChartLane?, _ ticks: [Double], colour: Color) -> [AxisEntry] {
        guard let lane else { return [] }
        return ticks.map { AxisEntry(position: lane.position($0), text: RunFormat.whole($0), colour: colour) }
    }

    private static func spoken(power: [Double], unit: String, heart: [Double]) -> String {
        func range(_ name: String, _ values: [Double], _ unit: String) -> String? {
            guard let low = values.min(), let high = values.max() else { return nil }
            return "\(name) \(RunFormat.fixed(low, digits: 0)) to \(RunFormat.fixed(high, digits: 0)) \(unit)"
        }
        return [range("Power", power, unit), range("heart rate", heart, "beats per minute")].compactMap { $0 }.joined(separator: ", ")
    }

    /// The title of a lane in the free space above its band.
    private func laneTitle(_ title: String, colour: Color, above lane: ChartLane, plot: CGRect) -> some View {
        Text(title)
            .scaledFont(11, weight: .medium)
            .foregroundStyle(colour)
            .frame(width: plot.width, alignment: .leading)
            .position(x: plot.midX, y: plot.maxY - lane.band.upperBound * plot.height - labelSize * 0.6)
            .allowsHitTesting(false)
    }

    /// The minutes under the chart: the smallest round step whose labels all fit.
    private func minuteLabels(end: Double, axisWidth: CGFloat) -> [(minute: Double, anchor: AxisLabels.Anchor)] {
        AxisTicks.fitting(in: 0...end, plotWidth: chartWidth - axisWidth - 8) { minute in
            TextWidth.of("\(RunFormat.whole(minute)) min", size: labelSize)
        }.map { ($0.value, $0.anchor) }
    }

    /// The workout strip on the time axis of the chart, so each block sits over its own step in the plot.
    private func strip(proxy: ChartProxy, plot: CGRect) -> some View {
        Canvas { context, _ in
            for step in steps {
                guard let start = proxy.position(forX: Double(step.startedAtSec) / 60),
                      let end = proxy.position(forX: Double(step.endedAtSec) / 60)
                else { continue }
                let share: CGFloat = step.kind == .work ? 1 : (step.kind == .recovery ? 0.42 : 0.66)
                let height: CGFloat = 16
                let rect = CGRect(x: plot.minX + start, y: height * (1 - share), width: max(1, end - start - 1.5), height: height * share)
                context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(step.kind.colour))
            }
        }
        .allowsHitTesting(false)
    }

    /// Averages the samples into about 240 points for the chart.
    private static func samples(_ detail: RunDetail, scale: PowerScale) -> [Sample] {
        let columns = detail.columns
        let count = columns.elapsedSec.count
        guard count > 0 else { return [] }
        let stride = max(1, count / 240)
        return Swift.stride(from: 0, to: count, by: stride).map { start in
            let end = min(count, start + stride)
            func mean(_ values: [Double?]) -> Double? {
                guard values.count >= end else { return nil }
                let window = values[start..<end].compactMap { $0 }
                return window.isEmpty ? nil : window.reduce(0, +) / Double(window.count)
            }
            return Sample(id: start, minute: Double(columns.elapsedSec[start]) / 60, power: mean(columns.powerW).map(scale.value), heart: mean(columns.heartRateBpm))
        }
    }
}

/// The rule of the selected point through the lanes of the chart, with a dot on each line.
private struct ChartScrub: View {
    let track: RouteTrack
    let scrub: MapScrub
    let plot: CGRect
    /// The last minute of the time axis.
    let end: Double
    /// The minute and the height of each drawn point of a lane. The heights go from 0 to 1.
    let lanes: [[(minute: Double, height: Double)]]

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if let index = scrub.index(in: track) {
            let theme = MapScheme(colorScheme).theme
            let minute = track.elapsedSec[index] / 60
            let x = plot.minX + min(1, minute / end) * plot.width
            ZStack {
                Rectangle()
                    .fill(Color(hex: theme.puckCore))
                    .frame(width: 1.2, height: plot.height)
                    .position(x: x, y: plot.midY)
                ForEach(lanes.indices, id: \.self) { lane in
                    if let height = Self.height(at: minute, on: lanes[lane]) {
                        ScrubDot(theme: theme).position(x: x, y: plot.maxY - height * plot.height)
                    }
                }
            }
            .allowsHitTesting(false)
        }
    }

    /// The height of the drawn line at `minute`, or `nil` before its first point. The line ends before the last sample.
    private static func height(at minute: Double, on line: [(minute: Double, height: Double)]) -> Double? {
        guard let first = line.first, let last = line.last, minute >= first.minute else { return nil }
        guard let after = line.firstIndex(where: { $0.minute >= minute }), after > 0 else { return minute > last.minute ? last.height : first.height }
        let (from, to) = (line[after - 1], line[after])
        let share = to.minute > from.minute ? (minute - from.minute) / (to.minute - from.minute) : 0
        return from.height + (to.height - from.height) * share
    }
}

/// The laps of a run without a plan: the time, the pace and the mean power of each lap.
private struct LapBreakdown: View {
    let laps: [RunStepResult]
    let scale: PowerScale

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let columns = ["Time", "Pace \(model.units.paceSymbol)", scale.unit]
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Laps")
            CompareGrid {
                CompareHeader(name: "Lap", columns: columns)
                ForEach(laps) { lap in
                    let pace = lap.averagePaceSecPerKm.map { RunFormat.pace(secondsPerKm: $0, unit: model.units) }
                    CompareRow(name: lap.name, columns: columns, values: [
                        RunFormat.duration(seconds: Double(lap.actualDurationSec)), pace ?? "-",
                        lap.averagePowerW.map { RunFormat.fixed(scale.value($0), digits: 0) } ?? "-",
                    ], strongColumn: 1)
                }
            }
        }
        .leveretCard()
    }
}

/// The rep splits: the mean power, the share in the target and the mean heart rate of each work step.
private struct RepBreakdown: View {
    /// The measure of the target. Its column comes first.
    private enum Measure { case power, heartRate, pace }

    let steps: [RunStepResult]
    let scale: PowerScale

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let rows = steps.filter(\.isRep)
        let measure = Self.measure(rows)
        let columns = columns(measure)
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Rep splits", trailing: RunStepResult.sharedWorkTarget(rows).flatMap(text).map { "Target \($0)" })
            CompareGrid {
                CompareHeader(name: "Rep", columns: columns)
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    CompareRow(name: "Rep \(index + 1)", columns: columns, values: values(row, measure), strongColumn: 0)
                }
            }
        }
        .leveretCard()
    }

    /// The measure that each target of the work steps has. Steps with other measures or without a target show power first.
    private static func measure(_ rows: [RunStepResult]) -> Measure {
        let measures = Set(rows.map { row -> Measure in
            switch row.target ?? PreparedStepTarget.none {
            case .heartRate: .heartRate
            case .pace: .pace
            case .power, .none: .power
            }
        })
        return measures.count == 1 ? measures.first ?? .power : .power
    }

    private func columns(_ measure: Measure) -> [String] {
        switch measure {
        case .power: [scale.unit, "In target %", "HR bpm"]
        case .heartRate: ["HR bpm", "In target %", scale.unit]
        case .pace: ["Pace \(model.units.paceSymbol)", "In target %", "HR bpm"]
        }
    }

    private func values(_ row: RunStepResult, _ measure: Measure) -> [String] {
        func whole(_ value: Double?) -> String { value.map { RunFormat.fixed($0, digits: 0) } ?? "-" }
        let (power, heart, share) = (whole(row.averagePowerW.map(scale.value)), whole(row.averageHeartRateBpm), whole(row.inTargetPct))
        switch measure {
        case .power: return [power, share, heart]
        case .heartRate: return [heart, share, power]
        case .pace:
            let pace = row.averagePaceSecPerKm.map { RunFormat.pace(secondsPerKm: $0, unit: model.units) }
            return [pace ?? "-", share, heart]
        }
    }

    /// The limits of a target with the unit, for example `285-300 W`.
    private func text(_ target: PreparedStepTarget) -> String? {
        func range(_ low: Double, _ high: Double) -> String { "\(RunFormat.fixed(low, digits: 0))-\(RunFormat.fixed(high, digits: 0))" }
        switch target {
        case let .power(low, high): return scale.text(scale.range(low, high))
        case let .heartRate(low, high): return "\(range(low, high)) bpm"
        case let .pace(low, high):
            let limits = [low, high].map { RunFormat.pace(secondsPerKm: $0, unit: model.units) }
            return "\(limits.joined(separator: "-")) \(model.units.paceSymbol)"
        case .none: return nil
        }
    }
}

/// Legend entries side by side. The entries stack when one line is too narrow.
struct FlowLegend<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) { content }
            VStack(alignment: .leading, spacing: 4) { content }
        }
    }
}

/// Edits the title, the family, the surface, the shoe, the effort, the power source, the race mark and the note of a run.
///
/// The sheet stays open with the typed values until the server stored them.
struct RunEditSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The run that the edit starts from.
    @State private var opened: RunRecord
    @State private var edit: RunEdit
    /// The fields that another device changed too.
    @State private var conflicts: [RunEdit.Field] = []
    @State private var isSaving = false

    init(run: RunRecord) {
        _opened = State(initialValue: run)
        _edit = State(initialValue: RunEdit(run))
    }

    var body: some View {
        NavigationStack {
            Form {
                if !conflicts.isEmpty {
                    RunConflictSection(fields: conflicts, edit: edit, newer: RunEdit(opened)) {
                        for field in conflicts { edit.take(field, from: RunEdit(opened)) }
                        conflicts = []
                    }
                }
                fields
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .showsFormErrors()
            .revealsConflict(!conflicts.isEmpty)
            .navigationTitle("Edit run")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(isSaving)
                }
            }
        }
        // A swipe must not drop the typed values.
        .interactiveDismissDisabled(isSaving || !conflicts.isEmpty || edit != RunEdit(opened))
    }

    @ViewBuilder
    private var fields: some View {
        TextField("Title", text: $edit.title, prompt: Text(opened.displayTitle))
        Picker("Family", selection: $edit.family) {
            Text("None").tag(RecordingFamily?.none)
            ForEach(RecordingFamily.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
        }
        Picker("Surface", selection: $edit.surface) {
            Text("None").tag(RunSurfaceChoice?.none)
            ForEach(RunSurfaceChoice.allCases) { Text($0.title).tag(Optional($0)) }
        }
        Picker("Shoe", selection: $edit.shoeId) {
            Text("None").tag(String?.none)
            ForEach(model.activeShoes) { Text($0.name).tag(Optional($0.id)) }
        }
        Picker("Effort", selection: $edit.effort) {
            Text("Not rated").tag(Int?.none)
            ForEach(1...5, id: \.self) { value in
                Text("\(value) \(CheckInSheet.effortName(value))").tag(Optional(value))
            }
        }
        if edit.powerSource != nil {
            Picker("Power source", selection: $edit.powerSource) {
                ForEach(RunPowerSource.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
            }
        }
        // An older server knows no automatic mark.
        Picker("Race", selection: $edit.race) {
            ForEach(RaceChoice.allCases.filter { $0 != .automatic || opened.raceMark != nil }, id: \.self) { Text($0.title).tag($0) }
        }
        TextField("Note", text: $edit.note, axis: .vertical).lineLimit(2...5)
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        model.errorMessage = nil
        switch await model.save(edit, of: opened) {
        case .saved: dismiss()
        case let .changedElsewhere(newer): (edit, opened, conflicts) = edit.resolved(from: opened, newer: newer)
        case .notSaved: break
        }
    }
}
