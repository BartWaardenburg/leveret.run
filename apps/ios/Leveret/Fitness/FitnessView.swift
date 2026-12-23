import Charts
import LeveretCore
import SwiftUI

/// The screens that the Fitness tab opens.
enum FitnessScreen: Hashable {
    case bestEfforts
    case settings
}

/// The Fitness tab: the critical power curve, the race prediction, and the recovery values.
struct FitnessView: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                CriticalPowerCard()
                UnreadableNotice(.run, model.fitness?.unreadableIds)
                if let series = model.fitnessSeries {
                    FormCard(series: series)
                    WeeklyLoadCard(series: series, estimatedDays: model.estimatedLoadDays, today: model.today)
                }
                PredictionCard()
                RecoveryCard()
                NavigationLink(value: FitnessScreen.bestEfforts) {
                    AdaptiveRow(spacing: 8) {
                        Label("Best efforts", systemImage: "stopwatch")
                            .scaledFont(16, weight: .semibold)
                            .foregroundStyle(Tokens.Colour.ink)
                        Spacer(minLength: 0)
                        Text(model.efforts(distanceM: 10000).first.map { "10K \(RunFormat.duration(seconds: $0.elapsedSeconds))" } ?? (model.totalsAreOutOfDate ? "-" : ""))
                            .scaledFont(15)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    .leveretCard()
                }
                .buttonStyle(.plain)
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .refreshable { await model.refresh() }
        .navigationTitle("Fitness")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { SyncBadge() }.sharedBackgroundVisibility(.hidden)
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink(value: FitnessScreen.settings) { Image(systemName: "gearshape") }
                    .accessibilityLabel("Settings")
            }
        }
        .navigationDestination(for: FitnessScreen.self) { screen in
            switch screen {
            case .bestEfforts: BestEffortsView()
            case .settings: SettingsView()
            }
        }
        .runReviewDestination()
    }
}

/// The best power for each duration, the modelled curve, the test efforts, CP and W'.
private struct CriticalPowerCard: View {
    @Environment(LeveretPhoneModel.self) private var model

    private static let ticks: [Double] = [5, 30, 60, 180, 300, 600, 1200, 3600]

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11
    @State private var chartWidth: CGFloat = 0

    var body: some View {
        let envelope = model.powerEnvelope.filter { $0.durationSec >= 5 }
        let fit = model.cpFit
        let cp = model.shownCp?.watts
        let tests = model.runsOnActiveScale.filter { $0.family == .test }.flatMap { run in
            run.bestPowers.filter { $0.durationSec == 180 || $0.durationSec == 720 }
        }
        let highest = max(envelope.map(\.watts).max() ?? 400, (cp ?? 0) * 1.2)
        let lowest = min(envelope.map(\.watts).min() ?? 0, (cp ?? 0) * 0.8)
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Critical power", trailing: lastTest.map { "Last test: \(DayText.short($0))" })
            AdaptiveRow {
                Readout(value: cp.map { RunFormat.fixed($0, digits: 0) } ?? "-", unit: "W", label: cpLabel, size: 28)
                // These two belong to the fit, and a manual critical power does not come from it.
                if !isManual {
                    Readout(value: fit.map { RunFormat.fixed($0.wPrimeJoules / 1000, digits: 1) } ?? "-", unit: "kJ", label: "W\u{2032}", size: 28)
                    if let fit {
                        Readout(value: "±\(RunFormat.fixed(fit.standardErrorPct, digits: 1))", unit: "%", label: "Fit error", size: 28)
                    }
                }
            }
            UnreadableNotice(.criticalPower, model.fitness?.unreadableCpIds)
            Chart {
                ForEach(envelope, id: \.durationSec) { point in
                    LineMark(x: .value("Seconds", Double(point.durationSec)), y: .value("Watts", point.watts), series: .value("Series", "Best"))
                        .foregroundStyle(Tokens.Colour.olive)
                        .interpolationMethod(.monotone)
                        .lineStyle(StrokeStyle(lineWidth: 2))
                }
                if let fit {
                    ForEach(Self.modelPoints, id: \.self) { seconds in
                        LineMark(x: .value("Seconds", seconds), y: .value("Watts", fit.watts(at: seconds)), series: .value("Series", "Model"))
                            .foregroundStyle(Tokens.Colour.deepOlive.opacity(0.6))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: Self.modelDash))
                    }
                }
                ForEach(Array(tests.enumerated()), id: \.offset) { _, point in
                    PointMark(x: .value("Seconds", Double(point.durationSec)), y: .value("Watts", point.watts))
                        .foregroundStyle(Tokens.Colour.ochre)
                        .symbolSize(36)
                }
                if let cp {
                    RuleMark(y: .value("CP", cp))
                        .foregroundStyle(Tokens.Colour.ink.opacity(0.6))
                        .lineStyle(StrokeStyle(lineWidth: 0.8, dash: Self.cpDash))
                }
            }
            .chartXScale(domain: 5...3600, type: .log)
            .chartYScale(domain: (lowest * 0.9)...(highest * 1.05))
            // A run longer than one hour has points after the last tick.
            .chartPlotStyle { $0.clipped() }
            .chartXAxis {
                let labels = timeLabels
                AxisMarks(values: labels.map { Self.ticks[$0.index] }) { value in
                    AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                    AxisTick()
                    AxisValueLabel(anchor: labels[value.index].anchor.unitPoint) {
                        Text(Self.durationLabel(Self.ticks[labels[value.index].index])).scaledFont(11).lineLimit(1).fixedSize()
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: typeSize.isAccessibilitySize ? 3 : 5)) { value in
                    AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                    AxisValueLabel { if let watts = value.as(Double.self) { Text(RunFormat.whole(watts)).scaledFont(11) } }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { chartWidth = $0 }
            .frame(height: typeSize.isAccessibilitySize ? 280 : 220)
            .accessibilityLabel("Power curve of the last 90 days")
            FlowLegend {
                legend(Tokens.Colour.olive, "Best 90 days, W")
                if fit != nil { legend(Tokens.Colour.deepOlive.opacity(0.6), "Model", dash: Self.modelDash) }
                // The readout above the chart has the number. A label in the chart would cover a curve.
                if cp != nil { legend(Tokens.Colour.ink.opacity(0.6), "CP", dash: Self.cpDash) }
                if !tests.isEmpty {
                    HStack(spacing: 5) {
                        Circle().fill(Tokens.Colour.ochre).frame(width: 7, height: 7)
                        Text("Test").scaledFont(12).foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
        }
        .leveretCard()
    }

    private var isManual: Bool { model.settings.cpMode == .manual }

    private var cpLabel: String {
        (["CP"] + [isManual ? "manual" : nil, model.shownCp?.source?.title].compactMap(\.self)).joined(separator: ", ")
    }

    /// The time labels that fit under the curve. The scale of the axis is logarithmic.
    private var timeLabels: [AxisLabels.Placement] {
        let ends = (low: log(Self.ticks[0]), high: log(Self.ticks[Self.ticks.count - 1]))
        return AxisLabels.fitting(
            widths: Self.ticks.map { TextWidth.of(Self.durationLabel($0), size: labelSize) },
            positions: Self.ticks.map { (log($0) - ends.low) / (ends.high - ends.low) },
            plotWidth: chartWidth - TextWidth.of("000", size: labelSize) - 8
        )
    }

    /// The day of the last test run on the scale of the active power source, or `nil` without a test.
    private var lastTest: String? {
        model.runsOnActiveScale.filter { $0.family == .test }.map(\.day).max()
    }

    private static let modelDash: [CGFloat] = [4, 3]
    private static let cpDash: [CGFloat] = [2, 3]
    private static let modelPoints: [Double] = [120, 150, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600]

    private static func durationLabel(_ seconds: Double) -> String {
        seconds < 60 ? "\(Int(seconds))s" : (seconds < 3600 ? "\(Int(seconds / 60))m" : "\(Int(seconds / 3600))h")
    }

    /// A line with the dash of its curve, because two of the curves have almost the same colour.
    private func legend(_ colour: Color, _ title: String, dash: [CGFloat] = []) -> some View {
        HStack(spacing: 5) {
            Path { path in
                path.move(to: CGPoint(x: 0, y: 1.5))
                path.addLine(to: CGPoint(x: 18, y: 1.5))
            }
            .stroke(colour, style: StrokeStyle(lineWidth: dash.isEmpty ? 3 : 1.5, dash: dash))
            .frame(width: 18, height: 3)
            Text(title).scaledFont(12).foregroundStyle(Tokens.Colour.muted)
        }
    }
}

/// Fitness, fatigue and form of today from the fitness series, with the change of fitness over 6 weeks.
///
/// The change shows only when the series holds the day 6 weeks before today. An empty series shows `-`.
private struct FormCard: View {
    let series: [FitnessModel.Day]

    var body: some View {
        AdaptiveRow {
            Readout(value: last.map { RunFormat.fixed($0.fitness, digits: 0) } ?? "-", label: fitnessLabel)
            Readout(value: last.map { RunFormat.fixed($0.fatigue, digits: 0) } ?? "-", label: "Fatigue")
            Readout(value: last.map { PlanAdaptationModel.signed($0.form.rounded()) } ?? "-", label: "Form")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .leveretCard()
    }

    private var last: FitnessModel.Day? { series.last }

    private var fitnessLabel: String {
        guard let last, let change = FitnessModel.fitnessChange(series, overDays: 42) else { return "Fitness" }
        return "Fitness, \(PlanAdaptationModel.signed(last.fitness.rounded() - (last.fitness - change).rounded())) in 6 wk"
    }
}

/// The load of each of the last 6 weeks as bars, with the ISO week under each bar.
///
/// The last full week is dark. The current week is not over, so its bar has the pale `currentBar` colour.
/// An empty series shows `-` for each week.
private struct WeeklyLoadCard: View {
    let series: [FitnessModel.Day]
    /// The days with a load that is an estimate.
    let estimatedDays: Set<String>
    let today: String

    @Environment(\.dynamicTypeSize) private var typeSize

    private struct WeekLoad: Identifiable {
        let id: Int
        let load: LoadValue?

        var text: String { load?.text ?? "-" }
    }

    var body: some View {
        let weeks = self.weeks
        let highest = max(weeks.compactMap(\.load?.value).max() ?? 1, 1)
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Weekly load")
            if typeSize.isAccessibilitySize {
                CompareGrid {
                    CompareHeader(name: "Week", columns: ["Load"])
                    ForEach(weeks) { week in
                        CompareRow(name: "W\(WeekLabel.isoWeekNumber(epochDay: week.id))", columns: ["Load"], values: [week.text], strongColumn: 0)
                    }
                }
            } else {
                bars(weeks, highest: highest)
            }
        }
        .leveretCard()
    }

    private func bars(_ weeks: [WeekLoad], highest: Double) -> some View {
        HStack(alignment: .bottom, spacing: 10) {
            ForEach(weeks) { week in
                let isCurrent = week.id == weeks.last?.id
                VStack(spacing: 4) {
                    Text(week.text)
                        .scaledFont(12, weight: .medium)
                        .foregroundStyle(Tokens.Colour.ink)
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .fill(isCurrent ? Tokens.Colour.currentBar : (week.id == weeks.dropLast().last?.id ? Tokens.Colour.deepOlive : Tokens.Colour.olive.opacity(0.55)))
                        .frame(height: max(3, 56 * (week.load?.value ?? 0) / highest))
                    Text("W\(WeekLabel.isoWeekNumber(epochDay: week.id))")
                        .scaledFont(11)
                        .foregroundStyle(Tokens.Colour.muted)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Week \(WeekLabel.isoWeekNumber(epochDay: week.id)), load \(LoadValue.spoken(week.text))")
            }
        }
    }

    /// The summed load of the last 6 weeks, oldest first. The newest week holds today.
    private var weeks: [WeekLoad] {
        guard let lastDay = IsoDay.epochDay(today) else { return [] }
        let current = WeekLabel.weekStart(epochDay: lastDay)
        var sums: [Int: LoadValue] = [:]
        for point in series {
            guard let day = IsoDay.epochDay(point.date) else { continue }
            let week = WeekLabel.weekStart(epochDay: day)
            sums[week] = (sums[week] ?? 0) + LoadValue(point.load, isEstimate: estimatedDays.contains(point.date))
        }
        return (0..<6).reversed().map { offset in
            let start = current - offset * 7
            return WeekLoad(id: start, load: series.isEmpty ? nil : sums[start] ?? 0)
        }
    }
}

/// Sleep, resting heart rate and HRV from Apple Health, each against its normal band of 30 days.
///
/// The card shows the raw values only and no combined score.
private struct RecoveryCard: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionTitle(title: "Recovery", trailing: model.recovery.isEmpty ? nil : "30 days")
            if model.recovery.isEmpty {
                Label("Apple Health not connected", systemImage: "heart.text.square")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.muted)
            } else {
                let contexts = model.recoveryContexts
                CompareGrid {
                    CompareHeader(name: "Normal band", columns: Self.columns)
                    metric("Sleep", .sleep, contexts.sleep, values: model.recovery.map(\.sleepHours), colour: Tokens.Colour.deepOlive)
                    metric("Resting HR bpm", .restingHeartRate, contexts.restingHeartRate, values: model.recovery.map(\.restingHeartRate), colour: Tokens.Colour.deepHeather)
                    metric("HRV ms", .hrv, contexts.hrv, values: model.recovery.map(\.hrvMs), colour: Tokens.Colour.ochre)
                }
            }
        }
        .leveretCard()
    }

    private static let columns = ["Now", "Low", "High"]

    @ViewBuilder
    private func metric(_ title: String, _ measure: RecoveryMeasure, _ context: RecoveryContext, values: [Double], colour: Color) -> some View {
        CompareRow(name: title, columns: Self.columns, values: measure.nowLowHigh(context), strongColumn: 0)
        Sparkline(values: values, colour: colour, band: context.band.map { $0.low...$0.high })
            .frame(height: 32)
            .accessibilityHidden(true)
    }
}
