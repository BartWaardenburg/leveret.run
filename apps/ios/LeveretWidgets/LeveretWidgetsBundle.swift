import LeveretCore
import SwiftUI
import WidgetKit

/// The widgets of Leveret.
@main
struct LeveretWidgetsBundle: WidgetBundle {
    var body: some Widget {
        PlaceholderWidget()
    }
}

/// A small widget that shows "Open Leveret" and opens the Today tab.
struct PlaceholderWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "run.leveret.widget.placeholder", provider: PlaceholderTimeline()) { _ in
            PlaceholderWidgetView()
        }
        .configurationDisplayName("Leveret")
        .description("Opens Leveret.")
        .supportedFamilies([.systemSmall])
    }
}

/// One entry for now. The widget content does not change over time.
struct PlaceholderTimeline: TimelineProvider {
    func placeholder(in context: Context) -> PlaceholderEntry {
        PlaceholderEntry(date: Date())
    }

    func getSnapshot(in context: Context, completion: @escaping (PlaceholderEntry) -> Void) {
        completion(PlaceholderEntry(date: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<PlaceholderEntry>) -> Void) {
        completion(Timeline(entries: [PlaceholderEntry(date: Date())], policy: .never))
    }
}

struct PlaceholderEntry: TimelineEntry {
    let date: Date
}

struct PlaceholderWidgetView: View {
    var body: some View {
        Text("Open Leveret")
            .font(Tokens.Font.interface(.headline, weight: .semibold))
            .foregroundStyle(Tokens.Colour.ink)
            .lineLimit(2)
            .minimumScaleFactor(0.7)
            .containerBackground(Tokens.Colour.surface, for: .widget)
            .widgetURL(URL(string: PhoneDeepLink.today.link))
    }
}
