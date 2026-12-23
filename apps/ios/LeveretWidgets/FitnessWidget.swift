import LeveretCore
import SwiftUI
import WidgetKit

/// The small widget: the critical power, W′, the form and the goal prediction.
struct FitnessWidget: Widget {
    static let kind = "run.leveret.widget.fitness"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: SnapshotTimeline()) { entry in
            FitnessWidgetView(entry: entry)
        }
        .configurationDisplayName("Fitness")
        .description("Your critical power, W\u{2032}, form and goal prediction.")
        .supportedFamilies([.systemSmall])
    }
}

struct FitnessWidgetView: View {
    let entry: SnapshotEntry

    var body: some View {
        Group {
            if let content = WidgetContent.fitness(snapshot: entry.snapshot, today: entry.day) {
                FitnessValuesView(content: content)
            } else {
                OpenLeveretView()
            }
        }
        .dynamicTypeSize(.xSmall ... .accessibility1)
        .containerBackground(Tokens.Colour.surface, for: .widget)
        .widgetURL(URL(string: PhoneDeepLink.fitness.link))
    }
}

/// The values of the fitness widget: the label row, the main number, a hairline and a table.
private struct FitnessValuesView: View {
    let content: WidgetContent.Fitness

    @ScaledMetric(relativeTo: .caption) private var markSize: CGFloat = 16

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 6) {
                Text(content.cpLabel)
                    .scaledFont(12, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.muted)
                Spacer(minLength: 4)
                if content.isDemo { DemoTag() }
                LeveretLogo()
                    .frame(width: markSize, height: markSize)
                    .widgetAccentable()
            }
            Spacer(minLength: 2)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(content.cpValue)
                    .scaledFont(34, weight: .bold)
                    .foregroundStyle(Tokens.Colour.ink)
                Text(content.cpUnit)
                    .scaledFont(13)
                    .foregroundStyle(Tokens.Colour.muted)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            Spacer(minLength: 4)
            Rectangle()
                .fill(Tokens.Colour.line)
                .frame(height: 1)
                .padding(.bottom, 6)
            // All rows have one text size: the largest one at which the longest row fits.
            ViewThatFits(in: .horizontal) {
                rows(size: 12)
                rows(size: 11)
                rows(size: 10)
                rows(size: 9, shrinks: true).minimumScaleFactor(0.7)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(content.accessibilityLabel)
    }

    /// The table at one text size. Without `shrinks`, each name keeps its full width, because the grid can cut a name also when the row fits.
    private func rows(size: CGFloat, shrinks: Bool = false) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 4) {
            row(content.wPrime, colour: Tokens.Colour.deepHeather, shrinks: shrinks)
            row(content.form, colour: Tokens.Colour.ink, shrinks: shrinks)
            if let goal = content.goal { row(goal, colour: Tokens.Colour.olive, shrinks: shrinks) }
        }
        .scaledFont(size)
        .lineLimit(1)
    }

    private func row(_ row: WidgetContent.Row, colour: Color, shrinks: Bool) -> some View {
        GridRow {
            Text(row.label)
                .foregroundStyle(Tokens.Colour.muted)
                .fixedSize(horizontal: !shrinks, vertical: false)
            Text(row.value)
                .fontWeight(.semibold)
                .foregroundStyle(colour)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .gridColumnAlignment(.trailing)
        }
    }
}

#Preview("Fitness", as: .systemSmall) {
    FitnessWidget()
} timeline: {
    SnapshotEntry.sample()
    SnapshotEntry(date: Date(), snapshot: nil)
}
