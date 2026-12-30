import LeveretCore
import SwiftUI
import UIKit

/// The elevation over the distance, with the grade colours of the map under an ink line.
struct ElevationStripView: View {
    enum Style {
        /// 84 points high, with a distance axis.
        case card
        /// The lane of the docked scrubber: 64 points high, with a tick at each kilometer or mile.
        case dock

        fileprivate var base: CGFloat { self == .card ? 84 : DockLane.base }
        /// The heights of the lowest and the highest point.
        fileprivate var line: ClosedRange<CGFloat> { self == .card ? 21...76 : DockLane.line }
    }

    let track: RouteTrack
    let scrub: MapScrub
    let unit: DistanceUnitChoice
    var style = Style.card

    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 11
    @State private var profile = Memo<RouteTrack, ElevationProfile>()

    var body: some View {
        let profile = profile.value(for: track) { ElevationProfile(track) }
        let theme = MapScheme(colorScheme).theme
        Canvas { context, size in
            guard profile.columns.count > 1 else { return }
            let places = profile.columns.map { CGPoint(x: $0.share * size.width, y: height(profile.share(of: $0.elevation))) }
            for run in profile.runs {
                var area = Path()
                area.addLines([CGPoint(x: places[run.range.lowerBound].x, y: style.base)] + places[run.range]
                    + [CGPoint(x: places[run.range.upperBound].x, y: style.base)])
                area.closeSubpath()
                context.fill(area, with: .color(Color(hex: run.band.map { theme.gradeRamp[$0] } ?? theme.easy)), style: FillStyle(antialiased: false))
            }
            var line = Path()
            line.addLines(places)
            context.stroke(line, with: .color(MapChrome.ink), style: StrokeStyle(lineWidth: 1.2, lineJoin: .round))
            if style == .dock { DockLane.drawBase(context, width: size.width, track: track, unit: unit) } else { drawAxis(context, width: size.width) }
        }
        .frame(height: style == .card ? style.base + labelSize * 1.5 : nil)
        .overlay {
            ScrubRule(track: track, scrub: scrub, size: style == .card ? .card : .dock, bottom: style.base) { index in
                track.elevationM[index].map { height(profile.share(of: $0)) }
            }
        }
    }

    private func height(_ share: Double) -> CGFloat {
        style.line.upperBound - share * (style.line.upperBound - style.line.lowerBound)
    }

    private func drawAxis(_ context: GraphicsContext, width: CGFloat) {
        let units = track.lengthM / unit.meters
        func text(_ value: Double) -> String { value == 0 ? "0 \(unit.symbol)" : RunFormat.whole(value) }
        let labels = AxisTicks.fitting(in: 0...units, plotWidth: width) { TextWidth.of(text($0), size: labelSize) }
        for label in labels {
            let resolved = context.resolve(Text(text(label.value)).font(.system(size: labelSize).monospacedDigit()).foregroundStyle(Tokens.Colour.muted))
            let half = resolved.measure(in: CGSize(width: width, height: 100)).width / 2
            let x = min(width - half, max(half, label.value / units * width))
            context.draw(resolved, at: CGPoint(x: x, y: style.base + labelSize * 0.9))
        }
    }
}

/// The columns that an elevation strip draws. A long route has more samples than the strip has pixels.
struct ElevationProfile {
    struct Column {
        /// The place on the distance axis, from 0 to 1.
        let share: Double
        let elevation: Double
        let band: Int?
    }

    /// Columns next to each other with one grade band. The last column is the first one of the next run.
    struct Run {
        let range: ClosedRange<Int>
        let band: Int?
    }

    let columns: [Column]
    let runs: [Run]
    private let low: Double
    private let span: Double

    private static let greatestCount = 320
    /// The smallest height of the strip in meters, so a level route does not look like a mountain.
    private static let leastSpanM = 20.0

    init(_ track: RouteTrack) {
        let known = track.elevationM.indices.filter { track.elevationM[$0] != nil }
        let step = max(1, Double(known.count - 1) / Double(Self.greatestCount - 1))
        let picked = known.isEmpty ? [] : (0..<min(known.count, Self.greatestCount)).map { known[min(known.count - 1, Int((Double($0) * step).rounded()))] }
        columns = picked.map { index in
            Column(
                share: track.lengthM > 0 ? track.distanceM[index] / track.lengthM : 0, elevation: track.elevationM[index] ?? 0,
                band: track.gradePct[index].map(RouteLensBands.gradeBand)
            )
        }
        var runs: [Run] = []
        var start = 0
        for index in columns.indices.dropFirst() where index == columns.count - 1 || columns[index].band != columns[start].band {
            runs.append(Run(range: start...index, band: columns[start].band))
            start = index
        }
        self.runs = runs
        let heights = columns.map(\.elevation)
        low = heights.min() ?? 0
        span = max(Self.leastSpanM, (heights.max() ?? 0) - low)
    }

    /// The place of `elevation` between the lowest point of the strip and its top, from 0 to 1.
    func share(of elevation: Double) -> Double { min(1, max(0, (elevation - low) / span)) }
}

/// The elevation card of a saved route. A drag to the side moves the point on the strip and on the map.
struct ElevationCard: View {
    let track: RouteTrack
    let scrub: MapScrub
    let unit: DistanceUnitChoice

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ElevationHeader(track: track, scrub: scrub, unit: unit)
            ElevationStripView(track: track, scrub: scrub, unit: unit)
                .overlay {
                    GeometryReader { geometry in
                        let select = { (x: CGFloat) in
                            scrub.index = track.index(nearestDistance: x / max(1, geometry.size.width) * track.lengthM)
                        }
                        Color.clear.contentShape(.rect).onTapGesture { select($0.x) }.gesture(SideScrub(onMove: select))
                    }
                }
                .accessibilityHidden(true)
        }
        .leveretCard()
        .background { ScrubHaptics(scrub: scrub, track: track, unit: unit) }
    }
}

/// The title of the elevation card, with the distance, the elevation and the grade of the selected point.
private struct ElevationHeader: View {
    let track: RouteTrack
    let scrub: MapScrub
    let unit: DistanceUnitChoice

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                title
                Spacer(minLength: 8)
                value
            }
            VStack(alignment: .leading, spacing: 2) {
                title
                value
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Elevation")
        .accessibilityValue(text)
        .scrubAdjustable(scrub, track: track)
    }

    private var title: some View {
        Text("Elevation").scaledFont(11, weight: .medium).tracking(0.88).textCase(.uppercase).foregroundStyle(Tokens.Colour.muted)
    }

    private var value: some View {
        Text(text).scaledFont(15, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
    }

    private var text: String {
        guard let index = scrub.index(in: track) else {
            let heights = track.elevationM.compactMap { $0 }
            return "\(RunFormat.shown(heights.min() ?? 0, digits: 0)) to \(RunFormat.shown(heights.max() ?? 0, digits: 0)) m"
        }
        return [
            unit.text(meters: track.distanceM[index], digits: 2), track.elevationM[index].map { "\(RunFormat.shown($0, digits: 0)) m" },
            track.gradePct[index].map(RunFormat.grade),
        ].compactMap(\.self).joined(separator: ", ")
    }
}

/// A drag to the side. A drag up or down stays with the scroll view.
private struct SideScrub: UIGestureRecognizerRepresentable {
    let onMove: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        guard recognizer.state == .began || recognizer.state == .changed else { return }
        onMove(context.converter.localLocation.x)
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
            let speed = pan.velocity(in: pan.view)
            return abs(speed.x) > abs(speed.y)
        }
    }
}
