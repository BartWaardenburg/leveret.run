import LeveretCore
import SwiftUI

/// The sleep, the resting heart rate and the HRV of the last morning, each next to its own 30-day band.
///
/// The sheet only shows values. It gives no verdict, no colour scale and no advice.
struct RecoveryContextSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let contexts = model.recoveryContexts
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                    HStack(alignment: .firstTextBaseline) {
                        Label("Apple Health", systemImage: "heart")
                            .scaledFont(15, weight: .semibold)
                            .foregroundStyle(Tokens.Colour.ink)
                        Spacer()
                        Text("Band: your 30-day normal")
                            .scaledFont(13)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    if model.recovery.isEmpty {
                        ContentUnavailableView("No Apple Health values", systemImage: "heart.text.square", description: Text("Leveret shows sleep, resting heart rate and HRV here when Apple Health shares them."))
                    } else {
                        CompareGrid {
                            CompareHeader(name: "Measure", columns: RecoveryRow.columns)
                            RecoveryRow(title: "Sleep", context: contexts.sleep, when: "Last night", format: Self.sleep)
                            Divider()
                            RecoveryRow(title: "Resting HR bpm", context: contexts.restingHeartRate, when: "This morning", format: { "\(Int($0.rounded()))" })
                            Divider()
                            RecoveryRow(title: "HRV (SDNN) ms", context: contexts.hrv, when: "Overnight", format: { "\(Int($0.rounded()))" })
                        }
                        .leveretCard()
                    }
                    Text("Apple Health values, unmerged.")
                        .scaledFont(13)
                        .foregroundStyle(Tokens.Colour.muted)
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .navigationTitle("Recovery")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    /// Hours as hours and minutes, for example `7h 42m`.
    static func sleep(_ hours: Double) -> String {
        let minutes = Int((hours * 60).rounded())
        return "\(minutes / 60)h \(String(format: "%02d", minutes % 60))m"
    }
}

/// One signal in the grid of the sheet: the last value next to the band limits, the band graphic, the time and the median.
private struct RecoveryRow: View {
    let title: String
    let context: RecoveryContext
    let when: String
    let format: (Double) -> String

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let band = context.band
        CompareRow(
            name: title,
            columns: Self.columns,
            values: [context.latest?.value, band?.low, band?.high].map { $0.map(format) ?? "-" },
            strongColumn: 0
        )
        if let band, let value = context.latest?.value {
            BandGraphic(band: band, value: value)
                .frame(height: 14)
        }
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                Text(timeText)
                Spacer()
                bandText.lineLimit(1)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(timeText)
                bandText.fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scaledFont(13)
        .foregroundStyle(Tokens.Colour.muted)
    }

    static let columns = ["Now", "Low", "High"]

    private var bandText: Text {
        if let band = context.band {
            return Text("Median \(format(band.median))")
        }
        return Text("\(context.validDays) of \(RecoveryBaseline.windowDays) days. A band needs \(RecoveryBaseline.minimumDays).")
    }

    private var timeText: String {
        guard let date = context.latest?.date else { return "" }
        return date == model.today ? when : DayText.relative(date, today: model.today)
    }
}

/// A neutral track with the band and a dot at the last value. It uses ink and line tones only.
private struct BandGraphic: View {
    let band: RecoveryBand
    let value: Double

    var body: some View {
        GeometryReader { proxy in
            let spread = max(band.high - band.low, abs(band.median) * 0.05, 0.1)
            let lower = min(band.low, value) - spread * 0.6
            let upper = max(band.high, value) + spread * 0.6
            let x = { (number: Double) -> CGFloat in proxy.size.width * CGFloat((number - lower) / (upper - lower)) }
            let mid = proxy.size.height / 2
            ZStack(alignment: .topLeading) {
                Capsule().fill(Tokens.Colour.line.opacity(0.6))
                    .frame(height: 2)
                    .offset(y: mid - 1)
                Capsule().fill(Tokens.Colour.muted.opacity(0.35))
                    .frame(width: max(4, x(band.high) - x(band.low)), height: 6)
                    .offset(x: x(band.low), y: mid - 3)
                Circle().fill(Tokens.Colour.ink)
                    .frame(width: 12, height: 12)
                    .offset(x: x(value) - 6, y: mid - 6)
            }
        }
        .accessibilityHidden(true)
    }
}
