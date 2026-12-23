import ActivityKit
import LeveretCore
import SwiftUI
import WidgetKit

/// The Live Activity of a watch recording on its way to the server: the Lock Screen banner and the Dynamic Island.
///
/// The activity only shows the sync. It has no control: the watch controls the run. A tap opens the Runs tab.
struct SyncActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: LeveretSyncAttributes.self) { context in
            SyncLockScreenView(content: Self.content(context))
                .dynamicTypeSize(.xSmall ... .accessibility1)
                .activityBackgroundTint(.black)
                .activitySystemActionForegroundColor(Tokens.Watch.label)
                .widgetURL(URL(string: PhoneDeepLink.runs.link))
        } dynamicIsland: { context in
            let content = Self.content(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    SyncMark(size: 22)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    SyncPercent(content: content)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(content.headline)
                        .scaledFont(14, weight: .semibold)
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 6) {
                        SyncDetailRow(content: content)
                        SyncFigures(content: content, size: 22)
                        SyncBar(content: content)
                    }
                    .dynamicTypeSize(.xSmall ... .accessibility1)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(content.accessibilityLabel)
                }
            } compactLeading: {
                SyncMark(size: 16)
            } compactTrailing: {
                SyncPercent(content: content)
            } minimal: {
                SyncRing(content: content)
            }
            .widgetURL(URL(string: PhoneDeepLink.runs.link))
            .keylineTint(Tokens.Watch.inTarget)
        }
    }

    private static func content(_ context: ActivityViewContext<LeveretSyncAttributes>) -> WidgetContent.SyncActivity {
        WidgetContent.syncActivity(
            phase: context.state.phase,
            fraction: context.state.fraction,
            isStale: context.isStale,
            deviceLabel: context.attributes.deviceLabel,
            title: context.attributes.title,
            routeName: context.attributes.routeName,
            distanceM: context.attributes.distanceM,
            durationSec: context.attributes.durationSec,
            unit: context.attributes.distanceUnit
        )
    }
}

/// The colour of the percent and the bar: sage while the sync runs or after it, amber after a stop.
private func accent(_ content: WidgetContent.SyncActivity) -> Color {
    content.phase == .failed ? Tokens.Watch.under : Tokens.Watch.inTarget
}

/// The Lock Screen banner, on black with the watch palette.
private struct SyncLockScreenView: View {
    let content: WidgetContent.SyncActivity

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                SyncMark(size: 20)
                Text(content.headline)
                    .scaledFont(15, weight: .semibold)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                Spacer(minLength: 8)
                SyncPercent(content: content)
            }
            SyncDetailRow(content: content)
            SyncFigures(content: content, size: 28)
            SyncBar(content: content)
        }
        .padding(16)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(content.accessibilityLabel)
    }
}

/// The mark in the warm off-white of the watch palette.
private struct SyncMark: View {
    @ScaledMetric private var side: CGFloat

    init(size: CGFloat) {
        _side = ScaledMetric(wrappedValue: size, relativeTo: .headline)
    }

    var body: some View {
        LeveretLogo(tint: Tokens.Watch.label)
            .frame(width: side, height: side)
    }
}

private struct SyncPercent: View {
    let content: WidgetContent.SyncActivity

    var body: some View {
        Text(content.percent)
            .scaledFont(13, weight: .semibold)
            .foregroundStyle(accent(content))
            .lineLimit(1)
    }
}

/// The message of a stopped sync, or the name of the run and the route as two texts.
private struct SyncDetailRow: View {
    let content: WidgetContent.SyncActivity

    var body: some View {
        Group {
            if let message = content.message {
                Text(message)
            } else {
                HStack(spacing: 12) {
                    Text(content.title)
                    if let route = content.routeName { Text(route) }
                }
            }
        }
        .scaledFont(12)
        .foregroundStyle(Tokens.Watch.label)
        .lineLimit(1)
        .minimumScaleFactor(0.92)
    }
}

/// The distance with its unit and the duration, bold.
private struct SyncFigures: View {
    let content: WidgetContent.SyncActivity
    let size: CGFloat

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(content.distance)
                    .scaledFont(size, weight: .bold)
                Text(content.distanceUnit)
                    .scaledFont(13, weight: .medium)
                    .foregroundStyle(Tokens.Watch.label)
            }
            Text(content.duration)
                .scaledFont(size, weight: .bold)
        }
        .foregroundStyle(.white)
        .lineLimit(1)
        .minimumScaleFactor(0.85)
    }
}

private struct SyncBar: View {
    let content: WidgetContent.SyncActivity

    var body: some View {
        WidgetProgressBar(fraction: content.fraction, colour: accent(content), track: Tokens.Watch.hairline)
    }
}

/// The minimal Dynamic Island view: a ring that fills with the share of the sync.
private struct SyncRing: View {
    let content: WidgetContent.SyncActivity

    var body: some View {
        ZStack {
            Circle().stroke(accent(content).opacity(0.25), lineWidth: 3)
            Circle()
                .trim(from: 0, to: content.fraction)
                .stroke(accent(content), style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .padding(2)
        .accessibilityLabel(content.accessibilityLabel)
    }
}

#if DEBUG
private let previewAttributes = LeveretSyncAttributes(
    runId: "preview",
    title: "5 x 4 min threshold",
    routeName: "Amstel Loop",
    deviceLabel: "Watch Ultra",
    distanceM: 10_420,
    durationSec: 2_880,
    distanceUnit: .km
)

#Preview("Lock Screen", as: .content, using: previewAttributes) {
    SyncActivityWidget()
} contentStates: {
    LeveretSyncAttributes.ContentState(phase: .transferring, fraction: 0.72)
    LeveretSyncAttributes.ContentState(phase: .stored, fraction: 1)
    LeveretSyncAttributes.ContentState(phase: .failed, fraction: 0.44)
}

#Preview("Island expanded", as: .dynamicIsland(.expanded), using: previewAttributes) {
    SyncActivityWidget()
} contentStates: {
    LeveretSyncAttributes.ContentState(phase: .transferring, fraction: 0.72)
}
#endif
