import Charts
import LeveretCore
import SwiftUI

/// The Fitness tab: the critical power curve, the half marathon range, and the recovery values.
struct FitnessView: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                CriticalPowerCard()
                HalfMarathonCard()
                RecoveryCard()
                NavigationLink {
                    BestEffortsView()
                } label: {
                    HStack {
                        Label("Best efforts", systemImage: "stopwatch")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Tokens.Colour.ink)
                        Spacer()
                        Text(model.efforts(distanceM: 10000).first.map { "10K \(RunFormat.duration(seconds: $0.elapsedSeconds))" } ?? "")
                            .font(.system(size: 15).monospacedDigit())
                            .foregroundStyle(Tokens.Colour.muted)
                        Image(systemName: "chevron.right").foregroundStyle(Tokens.Colour.line)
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
                NavigationLink { SettingsView() } label: { Image(systemName: "gearshape") }
                    .accessibilityLabel("Settings")
            }
        }
    }
}

/// The best power for each duration, the modelled curve, the test efforts, CP and W'.
private struct CriticalPowerCard: View {
    @Environment(LeveretPhoneModel.self) private var model

    private static let ticks: [Double] = [5, 30, 60, 180, 300, 600, 1200, 3600]

    var body: some View {
        let envelope = model.powerEnvelope.filter { $0.durationSec >= 5 }
        let fit = model.cpFit
        let cp = model.currentCp
        let testRuns = Set(model.runs.filter { $0.family == .test }.map(\.id))
        let tests = model.runs.filter { testRuns.contains($0.id) }.flatMap { run in
            run.bestPowers.filter { $0.durationSec == 180 || $0.durationSec == 720 }
        }
        let highest = max(envelope.map(\.watts).max() ?? 400, (cp ?? 0) * 1.2)
        let lowest = min(envelope.map(\.watts).min() ?? 0, (cp ?? 0) * 0.8)
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                SectionTitle(title: "Critical power")
            }
            HStack(spacing: 24) {
                Readout(value: cp.map { "\(Int($0.rounded()))" } ?? "-", unit: "W", label: "CP", size: 28)
                Readout(value: fit.map { RunFormat.fixed($0.wPrimeJoules / 1000, digits: 1) } ?? "-", unit: "kJ", label: "W'", size: 28)
                if let fit {
                    Readout(value: "±\(RunFormat.fixed(fit.standardErrorPct, digits: 1))", unit: "%", label: "Error", size: 17)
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
                            Text("CP \(Int(cp.rounded())) W").font(.system(size: 11, weight: .medium).monospacedDigit()).foregroundStyle(Tokens.Colour.ink)
                        }
                }
            }
            .chartXScale(domain: 5...3600, type: .log)
            .chartYScale(domain: (lowest * 0.9)...(highest * 1.05))
            .chartXAxis {
                AxisMarks(values: Self.ticks) { value in
                    AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                    AxisTick()
                    AxisValueLabel { if let seconds = value.as(Double.self) { Text(Self.durationLabel(seconds)) } }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 5)) { value in
                    AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                    AxisValueLabel { if let watts = value.as(Double.self) { Text("\(Int(watts))") } }
                }
            }
            .frame(height: 220)
            .accessibilityLabel("Power curve of the last 90 days")
            HStack(spacing: 14) {
                legend(Tokens.Colour.olive, "Best 90 days, W")
                if fit != nil { legend(Tokens.Colour.deepOlive.opacity(0.6), "Model") }
                if !tests.isEmpty {
                    HStack(spacing: 5) {
                        Circle().fill(Tokens.Colour.ochre).frame(width: 7, height: 7)
                        Text("Test").font(.system(size: 12)).foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
        }
        .leveretCard()
    }

    private static let modelPoints: [Double] = [120, 150, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600]

    private static func durationLabel(_ seconds: Double) -> String {
        seconds < 60 ? "\(Int(seconds))s" : (seconds < 3600 ? "\(Int(seconds / 60))m" : "\(Int(seconds / 3600))h")
    }

    private func legend(_ colour: Color, _ title: String) -> some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 1.5).fill(colour).frame(width: 12, height: 3)
            Text(title).font(.system(size: 12)).foregroundStyle(Tokens.Colour.muted)
        }
    }
}

/// The predicted half marathon range as a hairline with an olive band and the goal as an ink needle.
private struct HalfMarathonCard: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var editsGoal = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionTitle(title: "Half marathon")
            if let range = model.halfRange {
                let goal = model.halfGoalSec
                let low = min(range.fastestSec, goal) - 180
                let high = max(range.slowestSec, goal) + 180
                HStack(alignment: .firstTextBaseline) {
                    Readout(value: RunFormat.duration(seconds: range.likelySec), label: "Predicted", size: 28)
                    Spacer()
                    Button {
                        editsGoal = true
                    } label: {
                        Readout(value: RunFormat.duration(seconds: goal), label: "Goal", alignment: .trailing, size: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Change the goal")
                }
                GeometryReader { proxy in
                    rangeBar(range: range, goal: goal, low: low, high: high, width: proxy.size.width)
                }
                .frame(height: 28)
                .accessibilityElement()
                .accessibilityLabel("Predicted \(RunFormat.duration(seconds: range.likelySec)), goal \(RunFormat.duration(seconds: goal))")
                HStack {
                    Text("Range \(RunFormat.duration(seconds: range.fastestSec))-\(RunFormat.duration(seconds: range.slowestSec))")
                        .font(.system(size: 13).monospacedDigit())
                        .foregroundStyle(Tokens.Colour.muted)
                    Spacer()
                    Text("\(RunFormat.signedDuration(seconds: range.likelySec - goal)) to goal")
                        .font(.system(size: 13, weight: .medium).monospacedDigit())
                        .foregroundStyle(range.likelySec <= goal ? Tokens.Colour.deepOlive : Tokens.Colour.deepHeather)
                }
            } else {
                Text("No best effort from 3 km yet")
                    .font(.system(size: 15))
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
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.muted)
            } else {
                metric("Sleep", values: model.recovery.map(\.sleepHours), text: { hoursText($0) }, unit: nil, colour: Tokens.Colour.deepOlive)
                metric("Resting HR", values: model.recovery.map(\.restingHeartRate), text: { "\(Int($0))" }, unit: "bpm", colour: Tokens.Colour.deepHeather)
                metric("HRV", values: model.recovery.map(\.hrvMs), text: { "\(Int($0))" }, unit: "ms", colour: Tokens.Colour.ochre)
            }
        }
        .leveretCard()
    }

    private func metric(_ title: String, values: [Double], text: (Double) -> String, unit: String?, colour: Color) -> some View {
        let mean = values.reduce(0, +) / Double(max(values.count, 1))
        let deviation = (values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(max(values.count, 1))).squareRoot()
        let last = values.last ?? mean
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13)).foregroundStyle(Tokens.Colour.muted)
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(text(last)).font(.system(size: 22, weight: .semibold).monospacedDigit()).foregroundStyle(Tokens.Colour.ink)
                    if let unit { Text(unit).font(.system(size: 13)).foregroundStyle(Tokens.Colour.muted) }
                }
                Text("normal \(text(mean - deviation))-\(text(mean + deviation))")
                    .font(.system(size: 12).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            }
            .frame(width: 130, alignment: .leading)
            Sparkline(values: values, colour: colour, band: (mean - deviation)...(mean + deviation))
                .frame(height: 40)
        }
        .accessibilityElement(children: .combine)
    }

    private func hoursText(_ hours: Double) -> String {
        let minutes = Int((hours * 60).rounded())
        return "\(minutes / 60)h \(minutes % 60 < 10 ? "0" : "")\(minutes % 60)"
    }
}
