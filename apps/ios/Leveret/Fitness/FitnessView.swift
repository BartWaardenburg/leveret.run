import Charts
import LeveretCore
import SwiftUI

/// The screens that the Fitness tab opens.
enum FitnessScreen: Hashable {
    case bestEfforts
    case settings
}

/// The Fitness tab: the critical power curve, the half marathon range, and the recovery values.
struct FitnessView: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                CriticalPowerCard()
                if let series = fitnessSeries {
                    FormCard(series: series)
                    WeeklyLoadCard(series: series, today: model.today)
                }
                HalfMarathonCard()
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

    /// The fitness series of the API, carried to today with a rest day for each day after its newest day.
    ///
    /// Without the rest days, fitness, fatigue and form would show the values of the last day with a run.
    /// The series is empty while the totals are out of date, and `nil` for an account without a load.
    private var fitnessSeries: [FitnessModel.Day]? {
        if model.totalsAreOutOfDate { return [] }
        guard let series = model.fitness?.series, !series.isEmpty else { return nil }
        return FitnessModel.extended(series.map(\.day), through: model.today)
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
        let cp = model.shownCp
        let testRuns = Set(model.runs.filter { $0.family == .test }.map(\.id))
        let tests = model.runs.filter { testRuns.contains($0.id) }.flatMap { run in
            run.bestPowers.filter { $0.durationSec == 180 || $0.durationSec == 720 }
        }
        let highest = max(envelope.map(\.watts).max() ?? 400, (cp ?? 0) * 1.2)
        let lowest = min(envelope.map(\.watts).min() ?? 0, (cp ?? 0) * 0.8)
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Critical power", trailing: lastTest.map { "Last test: \(DayText.short($0))" })
            AdaptiveRow {
                Readout(value: cp.map { RunFormat.fixed($0, digits: 0) } ?? "-", unit: "W", label: "CP", size: 28)
                Readout(value: fit.map { RunFormat.fixed($0.wPrimeJoules / 1000, digits: 1) } ?? "-", unit: "kJ", label: "W\u{2032}", size: 28)
                if let fit {
                    Readout(value: "±\(RunFormat.fixed(fit.standardErrorPct, digits: 1))", unit: "%", label: "Fit error", size: 17)
                }
            }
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
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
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
                        .lineStyle(StrokeStyle(lineWidth: 0.8, dash: [2, 3]))
                        .annotation(position: .top, alignment: .trailing) {
                            // The readout above the chart shows the value. Large text has no free place next to the curve.
                            if !typeSize.isAccessibilitySize {
                                Text("CP \(RunFormat.fixed(cp, digits: 0)) W").scaledFont(11, weight: .medium).foregroundStyle(Tokens.Colour.ink)
                            }
                        }
                }
            }
            .chartXScale(domain: 5...3600, type: .log)
            .chartYScale(domain: (lowest * 0.9)...(highest * 1.05))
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
                if fit != nil { legend(Tokens.Colour.deepOlive.opacity(0.6), "Model") }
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

    /// The time labels that fit under the curve. The scale of the axis is logarithmic.
    private var timeLabels: [AxisLabels.Placement] {
        let ends = (low: log(Self.ticks[0]), high: log(Self.ticks[Self.ticks.count - 1]))
        return AxisLabels.fitting(
            widths: Self.ticks.map { TextWidth.of(Self.durationLabel($0), size: labelSize) },
            positions: Self.ticks.map { (log($0) - ends.low) / (ends.high - ends.low) },
            plotWidth: chartWidth - TextWidth.of("000", size: labelSize) - 8
        )
    }

    /// The day of the last test run, or `nil` without a test.
    private var lastTest: String? {
        model.runs.filter { $0.family == .test }.map(\.day).max()
    }

    private static let modelPoints: [Double] = [120, 150, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600]

    private static func durationLabel(_ seconds: Double) -> String {
        seconds < 60 ? "\(Int(seconds))s" : (seconds < 3600 ? "\(Int(seconds / 60))m" : "\(Int(seconds / 3600))h")
    }

    private func legend(_ colour: Color, _ title: String) -> some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 1.5).fill(colour).frame(width: 12, height: 3)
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
            Readout(value: last.map { RunFormat.fixed($0.fatigue, digits: 0) } ?? "-", label: "Fatigue, 7-day load")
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
    let today: String

    @Environment(\.dynamicTypeSize) private var typeSize

    private struct WeekLoad: Identifiable {
        let id: Int
        let load: Double?

        var text: String { load.map { RunFormat.fixed($0, digits: 0) } ?? "-" }
    }

    var body: some View {
        let weeks = self.weeks
        let highest = max(weeks.compactMap(\.load).max() ?? 1, 1)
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
                        .frame(height: max(3, 56 * (week.load ?? 0) / highest))
                    Text("W\(WeekLabel.isoWeekNumber(epochDay: week.id))")
                        .scaledFont(11)
                        .foregroundStyle(Tokens.Colour.muted)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Week \(WeekLabel.isoWeekNumber(epochDay: week.id)), load \(week.text)")
            }
        }
    }

    /// The summed load of the last 6 weeks, oldest first. The newest week holds today.
    private var weeks: [WeekLoad] {
        guard let lastDay = IsoDay.epochDay(today) else { return [] }
        let current = WeekLabel.weekStart(epochDay: lastDay)
        var sums: [Int: Double] = [:]
        for point in series {
            guard let day = IsoDay.epochDay(point.date) else { continue }
            sums[WeekLabel.weekStart(epochDay: day), default: 0] += point.load
        }
        return (0..<6).reversed().map { offset in
            let start = current - offset * 7
            return WeekLoad(id: start, load: series.isEmpty ? nil : sums[start] ?? 0)
        }
    }
}

/// The predicted half marathon range as a hairline with an olive band and the goal as an ink needle.
private struct HalfMarathonCard: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var editsGoal = false

    private static let columns = ["Fastest", "Estimate", "Slowest"]

    /// The goal pace for the 21.1 km of a half marathon, for example `Target 4:02 /km`, in the unit of the runner.
    private var targetPace: String {
        "Target \(model.units.paceText(secondsPerKm: model.halfGoalSec / 21.0975))"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionTitle(title: "Goal: Half marathon", trailing: targetPace)
            if let range = model.halfRange {
                let goal = model.halfGoalSec
                let low = min(range.fastestSec, goal) - 180
                let high = max(range.slowestSec, goal) + 180
                AdaptiveRow {
                    Readout(value: RunFormat.duration(seconds: range.likelySec), label: "Estimate", size: 28)
                    Spacer(minLength: 0)
                    Button {
                        editsGoal = true
                    } label: {
                        Readout(value: RunFormat.duration(seconds: goal), label: "Target", size: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Edit goal")
                }
                GeometryReader { proxy in
                    rangeBar(range: range, goal: goal, low: low, high: high, width: proxy.size.width)
                }
                .frame(height: 28)
                .accessibilityElement()
                .accessibilityLabel("Estimate \(RunFormat.duration(seconds: range.likelySec)), target \(RunFormat.duration(seconds: goal))")
                CompareGrid {
                    CompareHeader(name: "Measure", columns: Self.columns)
                    CompareRow(
                        name: "Time",
                        columns: Self.columns,
                        values: [range.fastestSec, range.likelySec, range.slowestSec].map { RunFormat.duration(seconds: $0) },
                        strongColumn: 1
                    )
                    CompareRow(
                        name: "Gap",
                        columns: Self.columns,
                        values: [range.fastestSec, range.likelySec, range.slowestSec].map { RunFormat.signedDuration(seconds: $0.rounded() - goal.rounded()) },
                        strongColumn: 1
                    )
                }
            } else if model.totalsAreOutOfDate {
                AdaptiveRow {
                    Readout(value: "-", label: "Estimate", size: 28)
                    Spacer(minLength: 0)
                    Readout(value: RunFormat.duration(seconds: model.halfGoalSec), label: "Target", size: 28)
                }
            } else {
                Text("No best effort from \(model.units.stepLength(meters: 3000)) yet")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.muted)
            }
        }
        .leveretCard()
        .sheet(isPresented: $editsGoal) { GoalSheet() }
    }

    private func rangeBar(range: RaceTimeRange, goal: Double, low: Double, high: Double, width: CGFloat) -> some View {
        func x(_ seconds: Double) -> CGFloat { width * (seconds - low) / (high - low) }
        return ZStack(alignment: .leading) {
            Rectangle().fill(Tokens.Colour.line).frame(height: 1)
            RoundedRectangle(cornerRadius: 3)
                .fill(Tokens.Colour.olive.opacity(0.35))
                .frame(width: max(2, x(range.slowestSec) - x(range.fastestSec)), height: 10)
                .offset(x: x(range.fastestSec))
            Rectangle().fill(Tokens.Colour.deepOlive).frame(width: 2, height: 14).offset(x: x(range.likelySec) - 1)
            Rectangle().fill(Tokens.Colour.ink).frame(width: 2, height: 28).offset(x: x(goal) - 1)
        }
        .frame(height: 28)
    }
}

/// Sets the goal time of the half marathon.
private struct GoalSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var hours = 1
    @State private var minutes = 30

    var body: some View {
        NavigationStack {
            HStack {
                Picker("Hours", selection: $hours) { ForEach(1...2, id: \.self) { Text("\($0) h").tag($0) } }
                Picker("Minutes", selection: $minutes) { ForEach(0..<60, id: \.self) { Text("\($0) min").tag($0) } }
            }
            .pickerStyle(.wheel)
            .navigationTitle("Goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        model.halfGoalSec = Double(hours * 3600 + minutes * 60)
                        dismiss()
                    }
                }
            }
            .onAppear {
                hours = Int(model.halfGoalSec) / 3600
                minutes = (Int(model.halfGoalSec) % 3600) / 60
            }
        }
        .presentationDetents([.height(300)])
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
