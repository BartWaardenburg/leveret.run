import Charts
import LeveretCore
import SwiftUI

/// The best efforts: a tile for each standard distance, the record progression of the chosen distance,
/// and its 5 fastest efforts with proportional bars.
struct BestEffortsView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var distance = 10000
    @State private var currentYear = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let efforts = model.efforts(distanceM: distance, currentYear: currentYear)
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: typeSize.isAccessibilitySize ? 1 : 3), spacing: 10) {
                    ForEach(BestEfforts.standardDistances, id: \.self) { value in
                        DistanceTile(distanceM: value, efforts: model.efforts(distanceM: value, currentYear: currentYear), isSelected: value == distance) {
                            distance = value
                        }
                    }
                }
                Picker("Period", selection: $currentYear) {
                    Text("All-time").tag(false)
                    Text(verbatim: model.records.map { String($0.year) } ?? "This year").tag(true)
                }
                .pickerStyle(.segmented)

                UnreadableNotice(.time, model.records?.unreadableIds)
                ProgressionCard(distanceM: distance, efforts: efforts)
                RankedCard(distanceM: distance, efforts: efforts)
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .navigationTitle("Best efforts")
    }
}

/// One distance: its name, the fastest time and a small progression line.
private struct DistanceTile: View {
    let distanceM: Int
    let efforts: [EffortRecord]
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 4) {
                Text(BestEfforts.label(distanceM: distanceM))
                    .scaledFont(14, weight: .semibold)
                    .foregroundStyle(isSelected ? Tokens.Colour.deepOlive : Tokens.Colour.muted)
                Text(BestEfforts.ranked(efforts, limit: 1).first.map { RunFormat.duration(seconds: $0.record.elapsedSeconds) } ?? "-")
                    .scaledFont(17, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .lineLimit(1)
                Sparkline(values: BestEfforts.recordSteps(efforts).map { -$0.bestSoFar }, colour: Tokens.Colour.olive)
                    .frame(height: 18)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Tokens.Colour.surface))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(isSelected ? Tokens.Colour.olive : Tokens.Colour.line.opacity(0.7), lineWidth: isSelected ? 2 : 0.5)
            )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// The fastest time over the dates: a smooth record line and every effort as a pale dot.
private struct ProgressionCard: View {
    let distanceM: Int
    let efforts: [EffortRecord]

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11
    @State private var chartWidth: CGFloat = 0

    var body: some View {
        let points = BestEfforts.progression(efforts)
        let records = points.filter(\.isRecord)
        let times = points.map(\.record.elapsedSeconds)
        let low = (times.min() ?? 0) * 0.99
        let high = (times.max() ?? 1) * 1.01
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "\(BestEfforts.label(distanceM: distanceM)) progression", trailing: records.last.map { RunFormat.duration(seconds: $0.bestSoFar) })
            if points.count > 1 {
                Chart {
                    ForEach(points) { point in
                        PointMark(x: .value("Date", Self.date(point.record.date)), y: .value("Time", point.record.elapsedSeconds))
                            .foregroundStyle(Tokens.Colour.line)
                            .symbolSize(24)
                    }
                    ForEach(records) { point in
                        LineMark(x: .value("Date", Self.date(point.record.date)), y: .value("Time", point.bestSoFar))
                            .foregroundStyle(Tokens.Colour.olive)
                            .interpolationMethod(.monotone)
                            .lineStyle(StrokeStyle(lineWidth: 2))
                        PointMark(x: .value("Date", Self.date(point.record.date)), y: .value("Time", point.bestSoFar))
                            .foregroundStyle(Tokens.Colour.deepOlive)
                            .symbolSize(30)
                    }
                }
                .chartYScale(domain: low...high, range: .plotDimension(startPadding: 4, endPadding: 4))
                .chartXScale(domain: .automatic(includesZero: false), range: .plotDimension(padding: 6))
                .chartYAxis {
                    AxisMarks(position: .leading, values: .automatic(desiredCount: typeSize.isAccessibilitySize ? 2 : 4)) { value in
                        AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                        AxisValueLabel { if let seconds = value.as(Double.self) { Text(RunFormat.duration(seconds: seconds)).scaledFont(11) } }
                    }
                }
                .chartXAxis {
                    let labels = dateLabels(points.map(\.record.date), timeWidth: TextWidth.of(RunFormat.duration(seconds: high), size: labelSize))
                    AxisMarks(values: labels.map { Self.date($0.date) }) { value in
                        AxisGridLine().foregroundStyle(Tokens.Colour.line.opacity(0.5))
                        AxisValueLabel(anchor: labels[value.index].anchor.unitPoint) {
                            Text(DayText.dayMonth(labels[value.index].date)).scaledFont(11).lineLimit(1).fixedSize()
                        }
                    }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { chartWidth = $0 }
                .frame(height: typeSize.isAccessibilitySize ? 240 : 180)
                .accessibilityLabel("Record progression")
            } else {
                Text(points.isEmpty ? (model.totalsAreOutOfDate ? "-" : "No effort yet") : "One effort so far").scaledFont(15).foregroundStyle(Tokens.Colour.muted)
            }
        }
        .leveretCard()
    }

    /// The effort days whose labels fit under the chart, with the place of each label.
    private func dateLabels(_ dates: [String], timeWidth: CGFloat) -> [(date: String, anchor: AxisLabels.Anchor)] {
        let days = Set(dates).sorted()
        guard let first = days.first.flatMap(IsoDay.epochDay), let last = days.last.flatMap(IsoDay.epochDay) else { return [] }
        let span = Double(max(1, last - first))
        return AxisLabels.fitting(
            widths: days.map { TextWidth.of(DayText.dayMonth($0), size: labelSize) },
            positions: days.map { Double((IsoDay.epochDay($0) ?? first) - first) / span },
            plotWidth: chartWidth - timeWidth - 12, spacing: 14
        ).map { (days[$0.index], $0.anchor) }
    }

    private static func date(_ text: String) -> Date {
        Date(timeIntervalSince1970: Double((IsoDay.epochDay(text) ?? 0) * 86400))
    }
}

/// Places 1 to 5 with the time, the gap to the fastest, and a bar for the speed.
private struct RankedCard: View {
    let distanceM: Int
    let efforts: [EffortRecord]

    @Environment(LeveretPhoneModel.self) private var model
    /// The width of the place column, such as `#5`. It scales with the text size, so the place stays on one line.
    @ScaledMetric(relativeTo: .subheadline) private var placeWidth: CGFloat = 28

    var body: some View {
        let ranked = BestEfforts.ranked(efforts)
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Top 5")
            UnreadableNotice(.time, model.unreadableTimes(distanceM: distanceM))
            if ranked.isEmpty {
                Text(model.totalsAreOutOfDate ? "-" : "No effort yet").scaledFont(15).foregroundStyle(Tokens.Colour.muted)
            } else {
                ColumnGroup(spacing: 12) {
                    EqualColumnHeaders(labels: labels)
                        .padding(.leading, placeWidth + 8)
                    rows(ranked)
                }
            }
        }
        .leveretCard()
    }

    @ViewBuilder
    private func rows(_ ranked: [RankedEffort]) -> some View {
        ForEach(ranked) { row in
            NavigationLink(value: row.record.runId) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("#\(row.rank)")
                        .scaledFont(15, weight: .semibold)
                        .foregroundStyle(row.rank == 1 ? Tokens.Colour.deepOlive : Tokens.Colour.muted)
                        .frame(width: placeWidth, alignment: .leading)
                    VStack(alignment: .leading, spacing: 4) {
                        EqualColumns(texts: [
                            RunFormat.duration(seconds: row.record.elapsedSeconds),
                            row.rank == 1 ? "-" : RunFormat.signedDuration(seconds: row.gapSeconds),
                            RunFormat.pace(secondsPerKm: row.record.secondsPerKm, unit: model.units),
                            DayText.short(row.record.date),
                        ], labels: labels) { index, text in
                            Text(text)
                                .scaledFont(index == 0 ? 17 : 13, weight: index == 0 ? .semibold : .regular)
                                .foregroundStyle(index == 0 ? Tokens.Colour.ink : Tokens.Colour.muted)
                        }
                        HairlineBar(fraction: row.barFraction, colour: row.rank == 1 ? Tokens.Colour.deepOlive : Tokens.Colour.olive.opacity(0.55), height: 5)
                    }
                }
                .contentShape(Rectangle())
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken(row))
            }
            .buttonStyle(.plain)
        }
    }

    private var labels: [String] { ["Time", "Gap", "Pace \(model.units.paceSymbol)", "Date"] }

    private func spoken(_ row: RankedEffort) -> String {
        let gap = row.rank == 1 ? "" : ", \(RunFormat.signedDuration(seconds: row.gapSeconds)) to the fastest"
        return "Number \(row.rank), \(RunFormat.duration(seconds: row.record.elapsedSeconds))\(gap), \(RunFormat.pace(secondsPerKm: row.record.secondsPerKm, unit: model.units)) \(model.units.spokenPace), \(DayText.short(row.record.date))"
    }
}
