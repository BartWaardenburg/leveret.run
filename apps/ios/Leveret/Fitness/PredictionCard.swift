import LeveretCore
import SwiftUI

/// The predicted time of the goal race against its target, or the predicted times of the standard distances.
struct PredictionCard: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var showsGoal = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let document = model.prediction {
                if let refusal = document.refusal {
                    SectionTitle(title: "Prediction")
                    PredictionRefusalView(refusal: refusal)
                } else if let race = document.goalRace, let goal = document.goal {
                    GoalPredictionView(race: race, goal: goal, target: document.target, cpWatts: document.cpWatts, raceCount: document.backtest.raceCount)
                } else {
                    SectionTitle(title: "Predictions")
                    if let race = document.goalRace { GoalRaceFacts(race: race) }
                    StandardPredictions(predictions: document.standard)
                    if document.goalRace == nil {
                        GlassPill("Add goal", systemImage: "flag") { showsGoal = true }.disabled(!model.canSavePlan)
                    }
                }
                UnreadableNotice(.setting, document.unreadableCpDates)
            } else {
                SectionTitle(title: "Prediction")
                if model.predictionFailed {
                    Label("Prediction not loaded", systemImage: "exclamationmark.triangle")
                        .scaledFont(15)
                        .foregroundStyle(Tokens.Colour.deepHeather)
                    GlassPill("Retry", systemImage: "arrow.clockwise") { Task { await model.reloadPrediction() } }
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 80)
                }
            }
        }
        .leveretCard()
        .sheet(isPresented: $showsGoal) { GoalSheet() }
    }
}

private struct PredictionRefusalView: View {
    let refusal: PredictionRefusal

    var body: some View {
        switch refusal {
        case .noCp:
            AdaptiveRow(spacing: 12) {
                Text("No CP").scaledFont(15).foregroundStyle(Tokens.Colour.muted)
                Spacer(minLength: 0)
                NavigationLink("Settings", value: FitnessScreen.settings)
                    .scaledFont(15, weight: .semibold)
                    .tint(Tokens.Colour.olive)
                    .frame(minHeight: PhoneLayout.touchTarget)
            }
        case .tooFewRuns:
            Text("Needs 3 runs with power").scaledFont(15).foregroundStyle(Tokens.Colour.muted)
        }
    }
}

/// The day of the goal race, the days until it, and its distance.
struct GoalRaceFacts: View {
    let race: GoalRace

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let distance = RaceDistance.name(meters: race.distanceKm * 1000, unit: model.units)
        Group {
            if distance == race.name { FactLine(DayText.short(race.date), daysLeft) } else { FactLine(DayText.short(race.date), distance, daysLeft) }
        }
        .scaledFont(14)
        .foregroundStyle(Tokens.Colour.muted)
    }

    private var daysLeft: String {
        guard let day = IsoDay.epochDay(race.date), let now = IsoDay.epochDay(model.today) else { return "" }
        return switch day - now {
        case ..<0: "Past"
        case 0: "Today"
        case 1: "1 day"
        default: "\(day - now) days"
        }
    }
}

/// The range of the goal race with the target as an ink needle, the methods, and the critical power that the target needs.
private struct GoalPredictionView: View {
    let race: GoalRace
    let goal: RacePrediction
    let target: PredictionTarget?
    let cpWatts: Double?
    let raceCount: Int

    @Environment(LeveretPhoneModel.self) private var model

    private static let columns = ["Fastest", "Predicted", "Slowest"]
    private static let methodColumn = ["Time"]
    private static let needColumns = ["Now", "Target", "Gap"]

    var body: some View {
        SectionTitle(title: race.title)
        GoalRaceFacts(race: race)
        AdaptiveRow {
            Readout(value: RunFormat.duration(seconds: goal.seconds), label: "Predicted", size: 28)
            Spacer(minLength: 0)
            if let target { Readout(value: RunFormat.duration(seconds: target.targetSeconds), label: "Target", size: 28) }
        }
        PredictionRangeBar(prediction: goal, target: target?.targetSeconds)
        CompareGrid {
            CompareHeader(name: "Measure", columns: Self.columns)
            row("Time") { RunFormat.duration(seconds: $0) }
            row("Pace \(model.units.paceSymbol)") { RunFormat.pace(secondsPerKm: $0 / (goal.distanceM / 1000), unit: model.units) }
            if let target { row("Gap to target") { RunFormat.durationChange(from: target.targetSeconds, to: $0) } }
        }
        Text(rangeSource).scaledFont(13).foregroundStyle(Tokens.Colour.muted)
        if goal.riegelSeconds != nil || goal.danielsSeconds != nil {
            Divider().overlay(Tokens.Colour.line)
            CompareGrid {
                CompareHeader(name: "Method", columns: Self.methodColumn)
                method("Power", goal.seconds)
                method("Riegel", goal.riegelSeconds)
                method("Daniels", goal.danielsSeconds)
            }
        }
        if let target, let cpWatts {
            Divider().overlay(Tokens.Colour.line)
            CompareGrid {
                CompareHeader(name: "Measure", columns: Self.needColumns)
                CompareRow(
                    name: "CP W",
                    columns: Self.needColumns,
                    values: [
                        RunFormat.fixed(cpWatts, digits: 0), RunFormat.fixed(target.requiredCpWatts, digits: 0),
                        PlanAdaptationModel.shownChange(from: cpWatts, to: target.requiredCpWatts),
                    ],
                    strongColumn: 1
                )
            }
        }
    }

    private func row(_ name: String, text: (Double) -> String) -> CompareRow {
        CompareRow(name: name, columns: Self.columns, values: [goal.lowSeconds, goal.seconds, goal.highSeconds].map(text), strongColumn: 1)
    }

    @ViewBuilder
    private func method(_ name: String, _ seconds: Double?) -> some View {
        if let seconds {
            CompareRow(name: name, columns: Self.methodColumn, values: [RunFormat.duration(seconds: seconds)], strongColumn: 0)
        }
    }

    private var rangeSource: String {
        switch goal.rangeSource {
        case .ownRaces: "Range from \(raceCount) \(raceCount == 1 ? "race" : "races")"
        case .published: "Range from published studies"
        }
    }
}

/// The predicted range as an olive band on a hairline. The target is an ink needle.
private struct PredictionRangeBar: View {
    let prediction: RacePrediction
    let target: Double?

    var body: some View {
        GeometryReader { proxy in
            let low = min(prediction.lowSeconds, target ?? .infinity)
            let high = max(prediction.highSeconds, target ?? 0)
            let margin = max((high - low) * 0.12, 1)
            let x = { (seconds: Double) -> CGFloat in proxy.size.width * (seconds - low + margin) / (high - low + 2 * margin) }
            ZStack(alignment: .leading) {
                Rectangle().fill(Tokens.Colour.line).frame(height: 1)
                RoundedRectangle(cornerRadius: 3)
                    .fill(Tokens.Colour.olive.opacity(0.35))
                    .frame(width: max(2, x(prediction.highSeconds) - x(prediction.lowSeconds)), height: 10)
                    .offset(x: x(prediction.lowSeconds))
                Rectangle().fill(Tokens.Colour.deepOlive).frame(width: 2, height: 14).offset(x: x(prediction.seconds) - 1)
                if let target { Rectangle().fill(Tokens.Colour.ink).frame(width: 2, height: 28).offset(x: x(target) - 1) }
            }
            .frame(height: 28)
        }
        .frame(height: 28)
        .accessibilityHidden(true)
    }
}

/// The predicted range of each standard distance.
private struct StandardPredictions: View {
    let predictions: [RacePrediction]

    @Environment(LeveretPhoneModel.self) private var model

    private static let columns = ["Fastest", "Predicted", "Slowest"]

    var body: some View {
        CompareGrid {
            CompareHeader(name: "Distance", columns: Self.columns)
            ForEach(predictions) { prediction in
                CompareRow(
                    name: RaceDistance.name(meters: prediction.distanceM, unit: model.units),
                    columns: Self.columns,
                    values: [prediction.lowSeconds, prediction.seconds, prediction.highSeconds].map { RunFormat.duration(seconds: $0) },
                    strongColumn: 1
                )
            }
        }
    }
}
