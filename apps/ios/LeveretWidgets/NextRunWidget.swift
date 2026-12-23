import LeveretCore
import SwiftUI
import WidgetKit

/// The medium widget: the next planned run with its workout strip, and the distance of the week.
struct NextRunWidget: Widget {
    static let kind = "run.leveret.widget.next-run"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: SnapshotTimeline()) { entry in
            NextRunWidgetView(entry: entry)
        }
        .configurationDisplayName("Next run")
        .description("Your next planned run and the distance of the week.")
        .supportedFamilies([.systemMedium])
    }
}

struct NextRunWidgetView: View {
    let entry: SnapshotEntry

    var body: some View {
        Group {
            if let content = WidgetContent.nextRun(snapshot: entry.snapshot, today: entry.day) {
                NextRunCardView(content: content)
            } else {
                OpenLeveretView()
            }
        }
        .dynamicTypeSize(.xSmall ... .accessibility2)
        .containerBackground(Tokens.Colour.surface, for: .widget)
        .widgetURL(URL(string: PhoneDeepLink.plan.link))
    }
}

/// The card of the medium widget. At large text sizes the facts row goes first, then the week bar.
private struct NextRunCardView: View {
    let content: WidgetContent.NextRunCard

    @Environment(\.widgetRenderingMode) private var renderingMode
    @ScaledMetric(relativeTo: .headline) private var markSize: CGFloat = 22
    @ScaledMetric(relativeTo: .caption) private var stripHeight: CGFloat = 20

    var body: some View {
        ViewThatFits(in: .vertical) {
            card(showsFacts: true, showsBar: true)
            card(showsFacts: false, showsBar: true)
            card(showsFacts: false, showsBar: false)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(content.accessibilityLabel)
    }

    private func card(showsFacts: Bool, showsBar: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                LeveretLogo()
                    .frame(width: markSize, height: markSize)
                    .widgetAccentable()
                VStack(alignment: .leading, spacing: 2) {
                    Text(content.title)
                        .displayFont(17)
                        .foregroundStyle(Tokens.Colour.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                    if showsFacts, let run = content.run {
                        HStack(spacing: 10) {
                            Text(run.day)
                            Text(run.distance)
                        }
                        .scaledFont(12)
                        .foregroundStyle(Tokens.Colour.muted)
                        .lineLimit(1)
                        .minimumScaleFactor(0.92)
                    }
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 4) {
                    if content.run?.onWatch == true { OnWatchBadge() }
                    if content.isDemo { DemoTag() }
                }
            }
            if let run = content.run {
                WorkoutStrip(steps: run.steps, height: stripHeight, monochrome: renderingMode == .accented)
                    .widgetAccentable()
            }
            Spacer(minLength: 0)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(content.week.label)
                        .foregroundStyle(Tokens.Colour.muted)
                    Spacer(minLength: 8)
                    if let done = content.week.done, let planned = content.week.planned {
                        Text(done)
                            .fontWeight(.semibold)
                            .foregroundStyle(Tokens.Colour.ink)
                        Text(planned)
                            .foregroundStyle(Tokens.Colour.muted)
                    } else {
                        Text(WidgetContent.missingValue)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                }
                .scaledFont(12)
                .lineLimit(1)
                .minimumScaleFactor(0.92)
                if showsBar {
                    WidgetProgressBar(fraction: content.week.fraction ?? 0, colour: Tokens.Colour.deepOlive)
                }
            }
        }
    }
}

/// The capsule that tells the runner that the watch holds the run.
private struct OnWatchBadge: View {
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "applewatch")
            Text(WidgetContent.onWatchLabel)
        }
        .scaledFont(11, weight: .medium)
        .foregroundStyle(Tokens.Colour.ink)
        .lineLimit(1)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(Tokens.Colour.line.opacity(0.6)))
    }
}

#Preview("Next run", as: .systemMedium) {
    NextRunWidget()
} timeline: {
    SnapshotEntry.sample()
    SnapshotEntry(date: Date(), snapshot: nil)
}
