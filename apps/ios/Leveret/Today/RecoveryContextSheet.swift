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
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Tokens.Colour.ink)
                        Spacer()
                        Text("Band: 10th to 90th percentile, 30 days")
                            .font(.system(size: 13))
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    if model.recovery.isEmpty {
                        ContentUnavailableView("No Apple Health values", systemImage: "heart.text.square", description: Text("Leveret shows sleep, resting heart rate and HRV here when Apple Health shares them."))
                    } else {
                        RecoveryRow(title: "Sleep", context: contexts.sleep, when: "Last night", format: Self.sleep)
                        RecoveryRow(title: "Resting HR", context: contexts.restingHeartRate, when: "This morning", format: { "\(Int($0.rounded())) bpm" })
                        RecoveryRow(title: "HRV (SDNN)", context: contexts.hrv, when: "Overnight", format: { "\(Int($0.rounded())) ms" })
                    }
                    Text("Raw values from Apple Health, shown next to each other. Leveret does not merge them into a score.")
                        .font(.system(size: 13))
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

/// One signal: the last value with its time, the band graphic and the band text.
private struct RecoveryRow: View {
    let title: String
    let context: RecoveryContext
    let when: String
    let format: (Double) -> String

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.muted)
                Text(context.latest?.value.map(format) ?? "-")
                    .font(.system(size: 24, weight: .semibold).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.ink)
                Spacer()
                Text(timeText)
                    .font(.system(size: 13))
                    .foregroundStyle(Tokens.Colour.muted)
            }
            if let band = context.band, let value = context.latest?.value {
                BandGraphic(band: band, value: value)
                    .frame(height: 14)
                Text("30 days: \(format(band.low)) to \(format(band.high)) · median \(format(band.median))")
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            } else {
                Text("Range: \(context.validDays) of \(RecoveryBaseline.windowDays) days. A band needs \(RecoveryBaseline.minimumDays).")
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            }
        }
        .leveretCard()
        .accessibilityElement(children: .combine)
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
