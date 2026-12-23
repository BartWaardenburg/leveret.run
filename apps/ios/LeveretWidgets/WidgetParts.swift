import LeveretCore
import SwiftUI
import WidgetKit

/// The mark and "Open Leveret": the content of a widget without a snapshot.
struct OpenLeveretView: View {
    @ScaledMetric(relativeTo: .headline) private var markSize: CGFloat = 28

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            LeveretLogo()
                .frame(width: markSize, height: markSize)
                .widgetAccentable()
            Spacer(minLength: 0)
            Text(WidgetContent.openAppTitle)
                .scaledFont(15, weight: .semibold)
                .foregroundStyle(Tokens.Colour.ink)
                .lineLimit(2)
                .minimumScaleFactor(0.75)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The word "Demo" in ochre, for a widget that shows demo values.
struct DemoTag: View {
    var body: some View {
        Text(WidgetContent.demoLabel)
            .scaledFont(11, weight: .semibold)
            .foregroundStyle(Tokens.Colour.ochre)
            .lineLimit(1)
            .accessibilityHidden(true)
    }
}

/// A thin bar with a filled share, on a track in the line colour.
struct WidgetProgressBar: View {
    let fraction: Double
    var colour: Color
    var track: Color = Tokens.Colour.line
    var height: CGFloat = 3

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(track)
                Capsule()
                    .fill(colour)
                    .frame(width: proxy.size.width * min(1, max(0, fraction.isFinite ? fraction : 0)))
                    .widgetAccentable()
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}
