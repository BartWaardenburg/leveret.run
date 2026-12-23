import LeveretCore
import SwiftUI
import WatchKit

/// The type faces of the watch. Every face uses tabular figures, so a changing number never moves sideways.
enum WatchFace: Hashable {
    /// The one main number of a screen: heavy system sans.
    case hero
    /// The secondary numbers: bold system sans.
    case number
    /// The uppercase micro labels, such as `LAP PACE`: semibold monospaced.
    case micro
    /// Interface text in system sans with a weight.
    case text(Font.Weight)

    /// The Dynamic Type curve that the face follows.
    var textStyle: Font.TextStyle {
        switch self {
        case .hero: return .largeTitle
        case .number: return .title3
        case .micro: return .caption2
        case .text: return .body
        }
    }

    /// The role of the face when the caller gives none: the hero face is a live hero, the rest is content.
    var standardRole: WatchTextRole {
        self == .hero ? .hero : .content
    }

    func font(size: CGFloat) -> Font {
        switch self {
        case .hero: return .system(size: size, weight: .heavy, design: .default).monospacedDigit()
        case .number: return .system(size: size, weight: .bold, design: .default).monospacedDigit()
        case .micro: return .system(size: size, weight: .semibold, design: .monospaced)
        case let .text(weight): return .system(size: size, weight: weight, design: .default).monospacedDigit()
        }
    }
}

/// Sets a watch font that follows the text size of the watch within the limits of its role.
///
/// `ScaledMetric` gives the size of the system curve for the text size. ``WatchTypeScale`` keeps that size
/// in the range of the role, and fits a live role to the width of a smaller case.
private struct WatchFontModifier: ViewModifier {
    let face: WatchFace
    let base: CGFloat
    let role: WatchTextRole
    @ScaledMetric private var scaled: CGFloat
    @Environment(\.liveTextLimit) private var limit

    init(face: WatchFace, base: CGFloat, role: WatchTextRole) {
        self.face = face
        self.base = base
        self.role = role
        _scaled = ScaledMetric(wrappedValue: base, relativeTo: face.textStyle)
    }

    func body(content: Content) -> some View {
        let size = WatchTypeScale.pointSize(
            base: Double(base),
            scaled: Double(scaled),
            role: role,
            screenWidth: Double(WKInterfaceDevice.current().screenBounds.width),
            limit: limit
        )
        content.font(face.font(size: CGFloat(size)))
    }
}

/// The case of this watch.
@MainActor
enum WatchCase {
    /// The factor from the lengths of the Paper boards in points to this screen. See ``WatchTypeScale/widthFactor(screenWidth:)``.
    static let unit = CGFloat(WatchTypeScale.widthFactor(screenWidth: Double(WKInterfaceDevice.current().screenBounds.width)))

    /// The side of the Action button, or `nil` for a watch without one. It is on the side without the Digital Crown.
    static let actionButton: HorizontalEdge? = {
        let device = WKInterfaceDevice.current()
        let size = device.screenBounds.size
        guard WatchHardware.hasActionButton(screenWidth: size.width, screenHeight: size.height) else { return nil }
        return device.crownOrientation == .left ? .trailing : .leading
    }()
}

extension EnvironmentValues {
    /// The largest growth of the live text on this screen. See ``WatchTypeScale/liveLimits``.
    @Entry var liveTextLimit = WatchTypeScale.liveLimits[0]
    /// `true` when the second numbers of a live screen take a smaller size, because the text at its smallest size is too high.
    @Entry var isLiveTextCompact = false
}

/// Shows a live screen with the largest text that fits the height of the case.
struct LiveTextFit<Content: View>: View {
    /// `true` for a screen that can also take `isLiveTextCompact`.
    var compact = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        ViewThatFits(in: .vertical) {
            ForEach(WatchTypeScale.liveLimits, id: \.self) { limit in
                content().environment(\.liveTextLimit, limit)
            }
            if compact, let limit = WatchTypeScale.liveLimits.last {
                content().environment(\.liveTextLimit, limit).environment(\.isLiveTextCompact, true)
            }
        }
    }
}

/// The rows of a live screen, closer to each other on a compact one. See ``LiveTextFit/compact``.
struct LiveRows<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @Environment(\.isLiveTextCompact) private var isCompact

    var body: some View {
        VStack(alignment: .leading, spacing: isCompact ? 1 : 4, content: content)
    }
}

extension View {
    /// Sets a watch font of `size` points at the default text size.
    ///
    /// Without a `role`, the hero face clamps as a live hero and every other face follows the text size as content.
    /// Pass `.live` for the numbers and labels of a live screen, so they keep their place on the screen.
    func watchFont(_ face: WatchFace, size: CGFloat, role: WatchTextRole? = nil) -> some View {
        modifier(WatchFontModifier(face: face, base: size, role: role ?? face.standardRole))
    }
}

extension DynamicTypeSize {
    /// The place of the size in the order of the Dynamic Type sizes, from 0 for `xSmall` to 11 for `accessibility5`.
    var step: Int {
        Self.allCases.firstIndex(of: self) ?? WatchTypeScale.defaultStep
    }
}

/// Columns of compared values with a hairline between them.
///
/// The columns stack with a hairline between the rows at a large text size, or when they do not fit the width.
struct WatchColumns<Content: View>: View {
    let count: Int
    var spacing: CGFloat = 6
    @ViewBuilder let content: () -> Content
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        if WatchTypeScale.stacksColumns(textSizeStep: textSize.step, columnCount: count) {
            stacked
        } else {
            ViewThatFits(in: .horizontal) {
                Group(subviews: content()) { subviews in
                    HStack(alignment: .top, spacing: spacing) {
                        ForEach(Array(subviews.enumerated()), id: \.offset) { index, subview in
                            if index > 0 {
                                Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                            }
                            subview
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                stacked
            }
        }
    }

    private var stacked: some View {
        Group(subviews: content()) { subviews in
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(subviews.enumerated()), id: \.offset) { index, subview in
                    if index > 0 {
                        Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
                    }
                    subview
                }
            }
        }
    }
}

/// A run screen that does not scroll: the title sits on the row of the system clock, and the content has the rest of
/// the screen down to the round corners, as on the Paper boards.
struct ClockRowScreen<Title: View, Content: View>: View {
    @ViewBuilder let title: () -> Title
    @ViewBuilder let content: () -> Content

    var body: some View {
        GeometryReader { geometry in
            let unit = geometry.size.width / WatchTypeScale.referenceWidth
            VStack(alignment: .leading, spacing: 0) {
                title()
                    // The clock leaves no space for a larger title.
                    .environment(\.liveTextLimit, 1)
                    .lineLimit(1)
                    .padding(.leading, 11 * unit)
                    // The system draws the clock at the end of this row, with a symbol before it.
                    .padding(.trailing, 68 * unit)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .frame(height: 15 * unit)
                    .padding(.top, 15 * unit)
                    .padding(.bottom, 6 * unit)
                content()
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
            .padding(.horizontal, 9 * unit)
            .padding(.bottom, 10 * unit)
        }
        .background(Tokens.Watch.ground)
        .ignoresSafeArea()
    }
}

/// One row of columns with fixed shares of the width and a hairline between them.
///
/// The shares do not follow the text, so a column stays in its place while its number changes.
struct ShareRow: Layout {
    let shares: [CGFloat]

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions(by: CGSize(width: WatchTypeScale.referenceWidth, height: 0)).width
        let heights = zip(subviews, shares).map { subview, share in
            subview.sizeThatFits(ProposedViewSize(width: width * share, height: nil)).height
        }
        return CGSize(width: width, height: heights.max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for (subview, share) in zip(subviews, shares) {
            let size = CGSize(width: bounds.width * share, height: bounds.height)
            subview.place(at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(size))
            x += size.width
        }
    }
}

extension View {
    /// Draws a hairline before a column of a ``ShareRow`` and keeps the text away from it.
    func columnDivider() -> some View {
        padding(.leading, 7)
            .frame(maxHeight: .infinity, alignment: .top)
            .overlay(alignment: .leading) { Rectangle().fill(Tokens.Watch.hairline).frame(width: 1) }
    }
}

extension View {
    /// Fades the lower edge of a scroll view while more content is under it, so cut content reads as content that scrolls.
    func fadesHiddenEnd() -> some View { modifier(HiddenEndFade()) }
}

private struct HiddenEndFade: ViewModifier {
    @State private var hidesEnd = false

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height - geometry.visibleRect.maxY > 2
            } action: { _, hides in
                hidesEnd = hides
            }
            .mask {
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, hidesEnd ? .clear : .black], startPoint: .top, endPoint: .bottom)
                        .frame(height: 22)
                }
            }
    }
}
