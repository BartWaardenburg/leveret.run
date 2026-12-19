import Charts
import LeveretCore
import SwiftUI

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

    var body: some View {
        Group {
            if let run = model.run(id: runId) {
                content(run)
            } else {
                ContentUnavailableView("Run removed", systemImage: "figure.run")
            }
        }
        .task(id: runId) {
            detail = await model.detail(for: runId)
            isLoading = false
        }
    }

    private func content(_ run: RunRecord) -> some View {
        let steps = detail.map(model.stepResults(for:)) ?? []
        let unit = model.settings.distanceUnit
        return ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                header(run)
                HStack {
                    Readout(value: RunFormat.distance(meters: run.distanceM, unit: unit, digits: 2), unit: unit.rawValue, label: "Distance")
                    Spacer()
                    Readout(value: RunFormat.duration(seconds: Double(run.durationSec)), label: "Time", alignment: .center)
                    Spacer()
                    if let power = run.averagePowerW {
                        Readout(value: "\(Int(power))", unit: "W", label: "Avg power", alignment: .trailing)
                    } else {
                        Readout(value: run.paceSecPerKm.map { RunFormat.pace(secondsPerKm: $0, unit: unit) } ?? "-", unit: "/\(unit.rawValue)", label: "Pace", alignment: .trailing)
                    }
                }
                .leveretCard()

                if let detail {
                    let route = detail.columns.route
                    if route.count > 1 {
                        RouteMap(points: route, colours: stepColours(detail, steps: steps, count: route.count))
                            .frame(height: 220)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Power and heart rate")
                        ReviewChart(detail: detail, steps: steps)
                            .frame(height: steps.isEmpty ? 220 : 246)
                        HStack(spacing: 16) {
                            legend(Tokens.Colour.olive, "Power W")
                            legend(Tokens.Colour.deepHeather, "Heart rate bpm")
                            if steps.contains(where: { $0.plannedPowerRange != nil }) {
                                legend(Tokens.Colour.olive.opacity(0.2), "Target")
                            }
                        }
                    }
                    .leveretCard()
                    if steps.contains(where: { $0.kind == .work }) {
                        RepBreakdown(steps: steps)
                    }
                } else if isLoading {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 120)
                } else {
                    Label("Samples not on this iPhone", systemImage: "icloud.slash")
                        .foregroundStyle(Tokens.Colour.muted)
                        .leveretCard()
                }

                details(run)
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .navigationTitle(run.displayTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Edit", systemImage: "pencil") { editing = true }
                    Button("Trim run", systemImage: "timeline.selection") { trimming = detail }
                        .disabled(detail == nil)
                    Button("Delete", systemImage: "trash", role: .destructive) { confirmsDelete = true }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Run actions")
            }
        }
        .sheet(isPresented: $editing) { RunEditSheet(run: run) }
        .sheet(item: $trimming, onDismiss: reloadDetail) { trimmed in RunTrimSheet(detail: trimmed) }
        .confirmationDialog("Delete \(run.displayTitle)?", isPresented: $confirmsDelete, titleVisibility: .visible) {
            Button("Delete run", role: .destructive) {
                Task { if await model.deleteRun(id: run.id) { dismiss() } }
            }
        }
    }

    /// Reads the detail again after a trim or a restore.
    private func reloadDetail() {
        Task { detail = await model.detail(for: runId) }
    }

    private func header(_ run: RunRecord) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(run.startDate.formatted(date: .complete, time: .shortened))
                    .font(.system(size: 14))
                    .foregroundStyle(Tokens.Colour.muted)
                Spacer()
                FamilyPill(family: run.family)
            }
            Text(run.displayTitle)
                .font(Tokens.Font.display(size: 30))
                .foregroundStyle(Tokens.Colour.ink)
            RunSignatureView(signature: run.signature64).frame(height: 36)
            if let trim = detail?.trim {
                Label("Trimmed to \(RunFormat.duration(seconds: Double(trim.startSec))) to \(RunFormat.duration(seconds: Double(trim.endSec)))", systemImage: "timeline.selection")
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            }
        }
        .leveretCard(wash: run.family?.colour ?? Tokens.Colour.line)
    }

    private func details(_ run: RunRecord) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Details")
            detailRow("Effort", run.effort.map { "\($0) \(CheckInSheet.effortName($0))" })
            detailRow("Shoe", model.shoe(id: run.shoeId)?.name)
            detailRow("Surface", run.surface?.title)
            detailRow("Heart rate", run.averageHeartRateBpm.map { "\(Int($0)) bpm avg" })
            detailRow("Climb", run.elevationGainM.map { "\(Int($0)) m" })
            detailRow("Decoupling", run.decouplingPct.map { "\(RunFormat.shown($0, digits: 1)) %" })
            detailRow("Efficiency", run.efficiencyWPerBpm.map { "\(RunFormat.fixed($0, digits: 2)) W/bpm" })
            if let note = run.note, !note.isEmpty {
                Text(note).font(.system(size: 15)).foregroundStyle(Tokens.Colour.ink).padding(.top, 4)
            }
        }
        .leveretCard()
    }

    @ViewBuilder
    private func detailRow(_ label: String, _ value: String?) -> some View {
        if let value {
            HStack {
                Text(label).foregroundStyle(Tokens.Colour.muted)
                Spacer()
                Text(value).foregroundStyle(Tokens.Colour.ink).monospacedDigit()
            }
            .font(.system(size: 15))
        }
    }

    private func legend(_ colour: Color, _ title: String) -> some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 1.5).fill(colour).frame(width: 12, height: 3)
            Text(title).font(.system(size: 12)).foregroundStyle(Tokens.Colour.muted)
        }
    }

    /// The colour of the step kind at each route point. Without step results every point is olive.
    private func stepColours(_ detail: RunDetail, steps: [RunStepResult], count: Int) -> [Color] {
        guard let first = steps.first else { return [] }
        let positioned = zip(detail.columns.elapsedSec, zip(detail.columns.lat, detail.columns.lon)).filter { $0.1.0 != nil && $0.1.1 != nil }
        guard positioned.count == count else { return [] }
        return positioned.map { elapsed, _ in
            let step = steps.last { elapsed >= $0.startedAtSec } ?? first
            return step.kind == .recovery ? Tokens.Colour.ochre : step.kind.colour
        }
    }
}

/// The power line with its target bands and step boundaries, and the heart rate line on its own scale.
private struct ReviewChart: View {
    let detail: RunDetail
    let steps: [RunStepResult]

    private struct Sample: Identifiable {
        let id: Int
        let minute: Double
        let power: Double?
        let heart: Double?
    }

    var body: some View {
        let samples = Self.samples(detail)
        let maxPower = max(samples.compactMap(\.power).max() ?? 400, 100) * 1.1
        let hearts = samples.compactMap(\.heart)
        let heartLow = (hearts.min() ?? 90) - 5
        let heartHigh = (hearts.max() ?? 180) + 5
        Chart {
            ForEach(steps) { step in
                if let range = step.plannedPowerRange, step.kind == .work {
                    RectangleMark(
                        xStart: .value("Start", Double(step.startedAtSec) / 60),
                        xEnd: .value("End", Double(step.endedAtSec) / 60),
                        yStart: .value("Low", range.lowerBound),
                        yEnd: .value("High", range.upperBound)
                    )
                    .foregroundStyle(Tokens.Colour.olive.opacity(0.18))
                }
                if step.startedAtSec > 0 {
                    RuleMark(x: .value("Step", Double(step.startedAtSec) / 60))
                        .foregroundStyle(Tokens.Colour.line)
                        .lineStyle(StrokeStyle(lineWidth: 0.5))
                }
            }
            ForEach(samples) { sample in
                if let power = sample.power {
                    AreaMark(x: .value("Minute", sample.minute), y: .value("Power", power))
                        .foregroundStyle(LinearGradient(colors: [Tokens.Colour.olive.opacity(0.18), .clear], startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Minute", sample.minute), y: .value("Power", power), series: .value("Series", "Power"))
                        .foregroundStyle(Tokens.Colour.olive)
                        .lineStyle(StrokeStyle(lineWidth: 1.4))
                }
                if let heart = sample.heart {
                    LineMark(
                        x: .value("Minute", sample.minute),
                        y: .value("Heart rate", (heart - heartLow) / (heartHigh - heartLow) * maxPower),
                        series: .value("Series", "Heart rate")
                    )
                    .foregroundStyle(Tokens.Colour.deepHeather)
                    .lineStyle(StrokeStyle(lineWidth: 1.2))
                }
            }
        }
        .chartYScale(domain: 0...maxPower)
        .chartOverlay { proxy in
            GeometryReader { geometry in
                if let anchor = proxy.plotFrame {
                    let plot = geometry[anchor]
                    strip(proxy: proxy, plot: plot)
                        .frame(width: geometry.size.width, height: 16)
                        .position(x: geometry.size.width / 2, y: plot.minY - 14)
                }
            }
        }
        .padding(.top, steps.isEmpty ? 0 : 26)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 6)) { value in
                AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                AxisValueLabel { if let minute = value.as(Double.self) { Text("\(Int(minute)) min") } }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                AxisValueLabel { if let watts = value.as(Double.self) { Text("\(Int(watts))") } }
            }
        }
        .accessibilityLabel("Power and heart rate chart")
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
    private static func samples(_ detail: RunDetail) -> [Sample] {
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
            return Sample(id: start, minute: Double(columns.elapsedSec[start]) / 60, power: mean(columns.powerW), heart: mean(columns.heartRateBpm))
        }
    }
}

/// The planned target and the done average of each work step.
private struct RepBreakdown: View {
    let steps: [RunStepResult]

    var body: some View {
        let rows = steps.filter { $0.kind == .work }
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Planned and done", trailing: "\(rows.count) work steps")
            HStack {
                Text("Step").frame(maxWidth: .infinity, alignment: .leading)
                Text("Target W").frame(width: 84, alignment: .trailing)
                Text("Done W").frame(width: 52, alignment: .trailing)
                Text("Diff W").frame(width: 44, alignment: .trailing)
            }
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(Tokens.Colour.muted)
            ForEach(rows) { row in
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(row.name).font(.system(size: 15)).foregroundStyle(Tokens.Colour.ink)
                        Text(RunFormat.duration(seconds: Double(row.actualDurationSec))).font(.system(size: 12).monospacedDigit()).foregroundStyle(Tokens.Colour.muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Text(target(row).map { "\(Int($0.lowerBound))-\(Int($0.upperBound))" } ?? "-")
                        .frame(width: 84, alignment: .trailing)
                        .foregroundStyle(Tokens.Colour.muted)
                    Text(row.averagePowerW.map { "\(Int($0.rounded()))" } ?? "-")
                        .frame(width: 52, alignment: .trailing)
                        .foregroundStyle(colour(row))
                    Text(diff(row))
                        .frame(width: 44, alignment: .trailing)
                        .foregroundStyle(colour(row))
                }
                .font(.system(size: 15, weight: .medium).monospacedDigit())
            }
        }
        .leveretCard()
    }

    /// The target in whole watts, as the table shows it.
    private func target(_ row: RunStepResult) -> ClosedRange<Double>? {
        row.plannedPowerRange.map { $0.lowerBound.rounded()...$0.upperBound.rounded() }
    }

    private func diff(_ row: RunStepResult) -> String {
        guard let target = target(row), let power = row.averagePowerW?.rounded() else { return "-" }
        if power > target.upperBound { return PlanAdaptationModel.shownChange(from: target.upperBound, to: power) }
        if power < target.lowerBound { return PlanAdaptationModel.shownChange(from: target.lowerBound, to: power) }
        return "0"
    }

    private func colour(_ row: RunStepResult) -> Color {
        guard let target = target(row), let power = row.averagePowerW?.rounded() else { return Tokens.Colour.ink }
        if power > target.upperBound { return Tokens.Colour.deepHeather }
        if power < target.lowerBound { return Tokens.Colour.ochre }
        return Tokens.Colour.deepOlive
    }
}

/// Edits the title, the family, the surface, the shoe, the effort and the note of a run.
struct RunEditSheet: View {
    let run: RunRecord

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var family: RecordingFamily?
    @State private var surface: RunSurfaceChoice?
    @State private var shoeId: String?
    /// The effort from 1 to 5, or `nil` for a run without a rating.
    @State private var effort: Int?
    @State private var note = ""

    var body: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $title, prompt: Text(run.displayTitle))
                Picker("Family", selection: $family) {
                    Text("None").tag(RecordingFamily?.none)
                    ForEach(RecordingFamily.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
                }
                Picker("Surface", selection: $surface) {
                    Text("None").tag(RunSurfaceChoice?.none)
                    ForEach(RunSurfaceChoice.allCases) { Text($0.title).tag(Optional($0)) }
                }
                Picker("Shoe", selection: $shoeId) {
                    Text("None").tag(String?.none)
                    ForEach(model.activeShoes) { Text($0.name).tag(Optional($0.id)) }
                }
                Picker("Effort", selection: $effort) {
                    Text("Not rated").tag(Int?.none)
                    ForEach(1...5, id: \.self) { value in
                        Text("\(value) \(CheckInSheet.effortName(value))").tag(Optional(value))
                    }
                }
                TextField("Note", text: $note, axis: .vertical).lineLimit(2...5)
            }
            .navigationTitle("Edit run")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task {
                            let patch = RunPatch(
                                from: run, title: title, family: family, shoeId: shoeId, effort: effort, note: note, surface: surface
                            )
                            if await model.updateRun(id: run.id, patch: patch) { dismiss() }
                        }
                    }
                }
            }
            .onAppear {
                title = run.title ?? ""
                family = run.family
                surface = run.surface
                shoeId = run.shoeId
                effort = run.effort
                note = run.note ?? ""
            }
        }
    }
}
