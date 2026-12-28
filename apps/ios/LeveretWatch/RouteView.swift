import LeveretCore
import SwiftUI

/// The numbers of the bottom row of the route page.
struct RouteMetrics: Equatable {
    /// The pace, such as `4:52`.
    let pace: String
    let power: String
    /// The distance of the run in meters.
    let distanceM: Double
    /// The units of the page.
    let display: WatchDisplay
}

/// The part of the route that fits the width of the map while the runner is on the route.
enum RouteZoom: Int, CaseIterable {
    case near, standard, wide, widest, whole

    /// The meters across the screen, or `nil` for the whole route.
    var spanM: Double? {
        switch self {
        case .near: return 300
        case .standard: return 600
        case .wide: return 1200
        case .widest: return 2400
        case .whole: return nil
        }
    }
}

/// The colours of the route page.
///
/// Sage is the route ahead and heather is the route behind. Amber is only for a runner off the route or without GPS.
private enum RouteColour {
    static let ahead = Tokens.Watch.inTarget
    /// Heather for a line on black, `#9C6A8F`.
    static let done = Color(hex: 0x9C6A8F)
    static let warning = Tokens.Watch.under
    /// The dark colours of the ground, from ``RoutePackStyle``.
    static let ground: [RoutePackClass: Color] = RoutePackClass.allCases.reduce(into: [:]) { colours, kind in
        colours[kind] = UInt32(RoutePackStyle.hexColor(of: kind).dropFirst(), radix: 16).map(Color.init(hex:))
    }
}

/// The route page of a run: the state, the distance left, the route with the runner on its ground, and the pace, power and distance.
///
/// The page takes values and no session, so it can draw any state. The Digital Crown sets the part of the route
/// on the map. The runner stays at one place and the map turns, so the direction of the run is up.
struct RouteView: View {
    let line: RouteLine
    /// The ground around the route, or `nil` for a map with only the route on black.
    let pack: RoutePack?
    let guidance: RouteGuidance
    let metrics: RouteMetrics
    @Binding var crown: Double
    @Environment(\.isLuminanceReduced) private var isDimmed

    private var isOff: Bool { guidance.status == .offRoute && guidance.hasSignal }
    private var distanceUnit: String { metrics.display.unit.symbol }

    var body: some View {
        GeometryReader { geometry in
            let unit = geometry.size.width / WatchTypeScale.referenceWidth
            ZStack(alignment: .top) {
                RouteMap(
                    line: line, pack: pack, guidance: guidance, zoom: zoom, distanceUnit: metrics.display.unit, isDimmed: isDimmed
                )
                .accessibilityHidden(true)
                VStack(spacing: 0) {
                    if isOff {
                        OffRouteBanner(distanceM: guidance.offRouteM, display: metrics.display, unit: unit, isDimmed: isDimmed)
                    } else {
                        header(unit: unit)
                    }
                    Spacer(minLength: 0)
                    footer(unit: unit)
                }
            }
        }
        .background(Tokens.Watch.ground)
        .ignoresSafeArea()
        .focusable()
        .digitalCrownRotation(
            $crown, from: 0, through: Double(RouteZoom.allCases.count - 1), by: 1, sensitivity: .low,
            isContinuous: false, isHapticFeedbackEnabled: true
        )
    }

    private var zoom: RouteZoom {
        WatchNumber.whole(crown).flatMap(RouteZoom.init(rawValue:)) ?? .standard
    }

    /// The state on the row of the system clock, then the distance left and the progress on the route.
    private func header(unit: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 3 * unit) {
            HStack(spacing: 4 * unit) {
                Circle()
                    .strokeBorder(state.colour, lineWidth: 1.5 * unit)
                    .overlay(Circle().fill(state.colour).padding(3 * unit))
                    .frame(width: 9 * unit, height: 9 * unit)
                MicroLabel(state.text, size: 10, colour: state.colour, role: .live)
            }
            .frame(height: 15 * unit)
            .padding(.leading, 11 * unit)
            // The system draws the clock at the end of this row, with a symbol before it when the iPhone is away.
            .padding(.trailing, 70 * unit)
            HStack(alignment: .firstTextBaseline, spacing: 4 * unit) {
                Text(metrics.display.distanceText(guidance.distanceLeftM, decimals: 1))
                    .watchFont(.hero, size: 32)
                    .foregroundStyle(Color.white.dimmed(isDimmed))
                    .contentTransition(.identity)
                Text("\(distanceUnit) left")
                    .watchFont(.text(.semibold), size: 12, role: .live)
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
            }
            .lineLimit(1)
            RouteProgressBar(progress: guidance.progress, unit: unit, isDimmed: isDimmed)
                .frame(height: 7 * unit)
                .accessibilityHidden(true)
        }
        .padding(.top, 15 * unit)
        .padding(.horizontal, 13 * unit)
        .padding(.bottom, 16 * unit)
        .background {
            LinearGradient(
                stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.84), .init(color: .clear, location: 1)],
                startPoint: .top, endPoint: .bottom
            )
        }
        .accessibilityElement(children: .combine)
    }

    private var state: (text: String, colour: Color) {
        guard guidance.hasSignal else { return ("No GPS", RouteColour.warning.dimmed(isDimmed)) }
        switch guidance.status {
        case .waiting: return ("Route", Tokens.Watch.label.dimmed(isDimmed))
        case .onRoute, .offRoute: return ("On route", RouteColour.ahead.dimmed(isDimmed))
        case .finished: return ("Finished", RouteColour.ahead.dimmed(isDimmed))
        }
    }

    /// The pace, the power and the distance. Off the route, the last column shows the distance left on the route.
    private func footer(unit: CGFloat) -> some View {
        HStack(alignment: .top, spacing: 0) {
            MetricCell(label: "Pace", labelUnit: metrics.display.unit.paceSymbol, value: metrics.pace, unit: nil, size: 18, labelSize: 9, role: .live)
                .frame(width: 57 * unit)
            divider
            MetricCell(label: "Power", labelUnit: metrics.display.shortPowerUnit, value: metrics.power, unit: nil, size: 18, labelSize: 9, role: .live)
                .padding(.leading, 7 * unit)
                .frame(width: 57 * unit)
            divider
            Group {
                if isOff {
                    MetricCell(
                        label: "Left", labelUnit: distanceUnit, value: metrics.display.distanceText(guidance.distanceLeftM, decimals: 1),
                        unit: nil, size: 18, labelSize: 9, role: .live
                    )
                } else {
                    MetricCell(
                        label: "Dist", labelUnit: distanceUnit, value: metrics.display.distanceText(metrics.distanceM, decimals: 1),
                        unit: "/ \(metrics.display.distanceText(line.lengthM, decimals: 1))", size: 18, labelSize: 9, role: .live
                    )
                }
            }
            .padding(.leading, 7 * unit)
        }
        .fixedSize(horizontal: false, vertical: true)
        // The three columns stay on one row, so the text stops at the largest size that fits them.
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.top, 8 * unit)
        .overlay(alignment: .top) { Rectangle().fill(Tokens.Watch.hairline).frame(height: 1) }
        .padding(.horizontal, 13 * unit)
        .padding(.top, 20 * unit)
        .padding(.bottom, 13 * unit)
        .background {
            LinearGradient(
                stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.3), .init(color: .black, location: 1)],
                startPoint: .top, endPoint: .bottom
            )
        }
    }

    private var divider: some View {
        Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
    }
}

/// The amber block of a runner off the route, with the distance to the nearest point of the route.
private struct OffRouteBanner: View {
    let distanceM: Double
    let display: WatchDisplay
    let unit: CGFloat
    let isDimmed: Bool

    private var ink: Color { isDimmed ? RouteColour.warning : Color(hex: 0x14110A) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4 * unit) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .watchFont(.text(.bold), size: 10, role: .live)
                    .foregroundStyle(ink)
                MicroLabel("Off route", size: 10, colour: ink, role: .live)
            }
            .frame(height: 15 * unit)
            .padding(.trailing, 60 * unit)
            HStack(alignment: .firstTextBaseline, spacing: 3 * unit) {
                Text(number)
                    .watchFont(.hero, size: 29)
                    .contentTransition(.identity)
                Text(isFar ? display.unit.symbol : "m")
                    .watchFont(.text(.bold), size: 14, role: .live)
            }
            .foregroundStyle(ink)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 15 * unit)
        .padding(.horizontal, 24 * unit)
        .padding(.bottom, 7 * unit)
        // The always-on screen shows the block as amber text on black, so it stays dark.
        .background(alignment: .topTrailing) {
            // The system draws a white clock in this corner, and a red symbol before it when the iPhone is away.
            UnevenRoundedRectangle(bottomLeadingRadius: 12 * unit, style: .continuous)
                .fill(.black)
                .frame(width: 84 * unit, height: 39 * unit)
        }
        .background(isDimmed ? Color.black : RouteColour.warning)
        .accessibilityElement(children: .combine)
    }

    private var isFar: Bool { distanceM >= 1000 }

    private var number: String {
        isFar ? display.distanceText(distanceM, decimals: 1) : WatchNumber.text(distanceM)
    }
}

/// The done and the open part of the route as two bars, with a white tick at the runner.
private struct RouteProgressBar: View {
    let progress: Double
    let unit: CGFloat
    let isDimmed: Bool

    var body: some View {
        GeometryReader { geometry in
            let tick = 2 * unit
            let gap = 2 * unit
            let free = max(geometry.size.width - tick - gap * 2, 0)
            let done = free * CGFloat(min(max(progress, 0), 1))
            HStack(spacing: gap) {
                Capsule().fill(RouteColour.done.dimmed(isDimmed)).frame(width: done, height: 3 * unit)
                Capsule().fill(Color.white.dimmed(isDimmed)).frame(width: tick)
                Capsule().fill(RouteColour.ahead.dimmed(isDimmed)).frame(width: free - done, height: 3 * unit)
            }
            .frame(maxHeight: .infinity)
        }
    }
}

/// The ground, the route and the runner on black, in one canvas. The page draws it one time per sample.
private struct RouteMap: View {
    let line: RouteLine
    let pack: RoutePack?
    let guidance: RouteGuidance
    let zoom: RouteZoom
    let distanceUnit: DistanceUnitChoice
    let isDimmed: Bool

    var body: some View {
        Canvas { context, size in
            var drawing = RouteDrawing(
                context: context, size: size, line: line, pack: pack, guidance: guidance, distanceUnit: distanceUnit, isDimmed: isDimmed
            )
            drawing.draw(zoom: zoom)
        }
    }
}

/// The drawing commands of one frame of the map. All lengths are points on a screen of 205 points wide times ``unit``.
private struct RouteDrawing {
    var context: GraphicsContext
    let size: CGSize
    let line: RouteLine
    let pack: RoutePack?
    let guidance: RouteGuidance
    let distanceUnit: DistanceUnitChoice
    let isDimmed: Bool

    private var unit: CGFloat { size.width / WatchTypeScale.referenceWidth }
    private var isOff: Bool { guidance.status == .offRoute && guidance.hasSignal }

    mutating func draw(zoom: RouteZoom) {
        guard size.width > 0, size.height > 0 else { return }
        let view = view(zoom: zoom)
        let map = transform(view)
        drawGround(map, view: view)
        let along = guidance.alongM
        let split = line.segment(at: along)
        let place = line.point(at: along)
        let done = path(Array(line.points[...split]) + [place], map)
        let ahead = path([place] + Array(line.points[(split + 1)...]), map)
        if isOff {
            for (width, opacity) in [(17.0, 0.08), (11.0, 0.14), (6.5, 0.24)] where !isDimmed {
                stroke(ahead, RouteColour.ahead.opacity(opacity), width)
            }
            stroke(done, RouteColour.done, 4)
            stroke(ahead, RouteColour.ahead, 4)
        } else {
            stroke(done, .black, 7.5)
            stroke(done, RouteColour.done, 4.5)
            stroke(ahead, .black, 8)
            stroke(ahead, RouteColour.ahead, 5)
            let runner = guidance.position.map { point($0, map) }
            let ends = view == .wholeRoute ? endMarks(map) : nil
            distanceMarks(map, taken: [runner, ends?.start, ends?.finish].compactMap(\.self))
            if let ends { draw(ends) }
        }
        guard let position = guidance.position else { return }
        let runner = point(position, map)
        if isOff, let nearest = guidance.nearest {
            stroke(path(guidance.stray + [position], map), RouteColour.done, 2)
            link(from: runner, to: point(nearest, map))
        } else {
            scaleBar(metersPerPoint: map.metersPerPoint)
        }
        mark(at: runner, map: map)
    }

    /// The part of the route on the map.
    private enum MapView: Equatable {
        case wholeRoute
        /// The runner on the route, with a fixed number of meters across the screen.
        case fixed(position: RoutePoint, spanM: Double)
        /// The runner off the route, with the nearest point of the route.
        case offRoute(position: RoutePoint)
    }

    /// The view for the state. The whole route shows before the first fix and without GPS, at each zoom.
    private func view(zoom: RouteZoom) -> MapView {
        guard let position = guidance.position, guidance.hasSignal else { return .wholeRoute }
        if isOff { return .offRoute(position: position) }
        return zoom.spanM.map { .fixed(position: position, spanM: $0) } ?? .wholeRoute
    }

    /// The map of `view`: north up for the whole route, else the course up.
    private func transform(_ view: MapView) -> RouteMapTransform {
        let heading = guidance.courseDegrees ?? 0
        switch view {
        case .wholeRoute:
            return .fitting(
                line, minX: 24 * unit, minY: size.height * 0.4, width: size.width - 48 * unit, height: size.height * 0.3
            )
        case let .offRoute(position):
            // The nearest point of the route sits at most 44 points from the runner, inside the free part of the map.
            return RouteMapTransform(
                center: position, headingDegrees: heading, metersPerPoint: max(guidance.offRouteM / (44 * unit), 0.5),
                anchor: RoutePoint(x: size.width / 2, y: size.height * 0.53)
            )
        case let .fixed(position, spanM):
            return RouteMapTransform(
                center: position, headingDegrees: heading, metersPerPoint: spanM / size.width,
                anchor: RoutePoint(x: size.width / 2, y: size.height * 0.62)
            )
        }
    }

    /// The water, the woods, the open land, the roads and the paths of the pack, with one path per class.
    ///
    /// The index limits the points of a frame. The always-on screen draws only paths and major roads.
    private func drawGround(_ map: RouteMapTransform, view: MapView) {
        guard let pack else { return }
        let isWholeRoute: Bool, spanM: Double
        switch view {
        case .wholeRoute: (isWholeRoute, spanM) = (true, 0)
        case let .fixed(_, span): (isWholeRoute, spanM) = (false, span)
        case .offRoute: (isWholeRoute, spanM) = (false, RoutePackStyle.spanM(metersPerPoint: map.metersPerPoint))
        }
        let visible = pack.index.features(
            in: map.window(width: size.width, height: size.height), lod: RoutePackStyle.lod(isWholeRoute: isWholeRoute),
            visibleClasses: RoutePackStyle.visibleClasses(spanM: spanM, isWholeRoute: isWholeRoute, isDimmed: isDimmed)
        )
        let affine = RouteMapTransform.Affine(map)
        for kind in RoutePackStyle.drawOrder {
            guard let indices = visible[kind], let colour = RouteColour.ground[kind],
                  let width = RoutePackStyle.width(of: kind, spanM: spanM, isWholeRoute: isWholeRoute, isDimmed: isDimmed)
            else { continue }
            var path = Path()
            for index in indices {
                let feature = pack.features[index]
                for (number, ring) in feature.rings.enumerated() {
                    let points = ring.map { point in
                        let place = affine.apply(point)
                        return CGPoint(x: place.x, y: place.y)
                    }
                    if feature.isPolygon {
                        add(ring: points, isHole: number > 0, to: &path)
                    } else {
                        path.addLines(points)
                    }
                }
            }
            if kind.isPolygon {
                context.fill(path, with: .color(colour))
            } else {
                stroke(path, colour, width)
            }
        }
    }

    /// Adds one ring of a polygon.
    ///
    /// The fill depends on the ring order of `LRP1`: the first ring of each polygon is its outline, and each next ring
    /// is a hole in that outline. The direction of a ring in the pack has no meaning.
    /// Each outline turns one way and each hole turns the other way. The nonzero fill rule then keeps the holes open
    /// and fills the area where two polygons overlap, such as grass in a park. The even-odd rule leaves that area black.
    private func add(ring: [CGPoint], isHole: Bool, to path: inout Path) {
        guard var previous = ring.last else { return }
        var area = 0.0
        for point in ring {
            area += previous.x * point.y - point.x * previous.y
            previous = point
        }
        path.addLines((area < 0) == isHole ? ring : ring.reversed())
        path.closeSubpath()
    }

    private func point(_ place: RoutePoint, _ map: RouteMapTransform) -> CGPoint {
        let result = map.apply(place)
        return CGPoint(x: result.x, y: result.y)
    }

    private func path(_ points: [RoutePoint], _ map: RouteMapTransform) -> Path {
        var path = Path()
        path.addLines(points.map { point($0, map) })
        return path
    }

    private func stroke(_ path: Path, _ colour: Color, _ width: CGFloat) {
        context.stroke(
            path, with: .color(colour.dimmed(isDimmed && colour != .black)),
            style: StrokeStyle(lineWidth: width * unit, lineCap: .round, lineJoin: .round)
        )
    }

    /// The places of the start and the finish on the map of the whole route. The two marks of a loop stand side by side.
    private func endMarks(_ map: RouteMapTransform) -> (start: CGPoint, finish: CGPoint) {
        let start = point(line.points[0], map), finish = point(line.points[line.points.count - 1], map)
        let layout = RouteMarks.layout(
            start: RouteMarks.Place(x: start.x, y: start.y), finish: RouteMarks.Place(x: finish.x, y: finish.y), marks: [],
            diameter: Self.endMarkDiameter * unit, spacing: 1.5 * unit
        )
        return (CGPoint(x: layout.start.x, y: layout.start.y), CGPoint(x: layout.finish.x, y: layout.finish.y))
    }

    /// The outer diameter of a start or finish mark, with its black edge.
    private static let endMarkDiameter = 11.0

    /// The start is an open ring of 8 points and the finish is a filled one. A black edge keeps them apart from the line.
    private func draw(_ ends: (start: CGPoint, finish: CGPoint)) {
        let white = GraphicsContext.Shading.color(Tokens.Watch.label.dimmed(isDimmed))
        for place in [ends.start, ends.finish] {
            context.fill(circle(place, radius: Self.endMarkDiameter / 2), with: .color(.black))
        }
        context.stroke(circle(ends.start, radius: 3.1), with: white, lineWidth: 1.8 * unit)
        context.fill(circle(ends.finish, radius: 4), with: white)
    }

    /// A dot and a label at each whole kilometer. A wide map skips kilometers, so two labels never touch.
    /// A mark near a place in `taken`, such as the runner, has no label.
    private func distanceMarks(_ map: RouteMapTransform, taken: [CGPoint]) {
        let spacing = distanceUnit.meters / map.metersPerPoint / unit
        guard let step = [1, 2, 5, 10, 20].first(where: { Double($0) * spacing >= 48 }) else { return }
        for mark in stride(from: step, to: Int(min(line.lengthM / distanceUnit.meters, 1000).rounded(.up)), by: step) {
            let distance = Double(mark) * distanceUnit.meters
            let place = point(line.point(at: distance), map)
            guard CGRect(origin: .zero, size: size).contains(place) else { continue }
            context.fill(circle(place, radius: 1.6), with: .color(Color(hex: 0x0A0D0A)))
            if taken.contains(where: { hypot(place.x - $0.x, place.y - $0.y) < 26 * unit }) { continue }
            // The label sits at a right angle to the line, on its right or its left side, so it does not cover the line.
            let segment = line.segment(at: distance)
            let start = point(line.points[segment], map), end = point(line.points[segment + 1], map)
            let length = max(hypot(end.x - start.x, end.y - start.y), 0.001)
            let side: CGFloat = end.y > start.y ? -1 : 1
            let normal = CGPoint(x: -(end.y - start.y) / length * side, y: (end.x - start.x) / length * side)
            let anchor: UnitPoint = normal.x > 0.4 ? .leading : normal.x < -0.4 ? .trailing : normal.y > 0 ? .top : .bottom
            context.draw(
                Text("\(distanceUnit.symbol.uppercased()) \(mark)")
                    .font(.system(size: 7.6 * unit, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed)),
                at: CGPoint(x: place.x + normal.x * 6 * unit, y: place.y + normal.y * 6 * unit), anchor: anchor
            )
        }
    }

    /// The dotted line to the nearest point of the route, with a ring at that point.
    private func link(from runner: CGPoint, to nearest: CGPoint) {
        let amber = RouteColour.warning.dimmed(isDimmed)
        var dotted = Path()
        dotted.addLines([runner, nearest])
        context.stroke(
            dotted, with: .color(amber),
            style: StrokeStyle(lineWidth: 2 * unit, lineCap: .round, dash: [0.05 * unit, 4.8 * unit])
        )
        let sage = RouteColour.ahead.dimmed(isDimmed)
        context.fill(circle(nearest, radius: 3.75), with: .color(.black))
        context.stroke(circle(nearest, radius: 3.75), with: .color(sage), lineWidth: 1.75 * unit)
        context.stroke(circle(nearest, radius: 7.5), with: .color(sage.opacity(0.5)), lineWidth: 1 * unit)
        let dx = nearest.x - runner.x, dy = nearest.y - runner.y
        guard hypot(dx, dy) > 26 * unit else { return }
        var pointer = context
        pointer.translateBy(x: runner.x, y: runner.y)
        pointer.rotate(by: .radians(atan2(dy, dx)))
        var tip = Path()
        tip.addLines([(19.5, 0), (15, -3.2), (15, 3.2)].map { CGPoint(x: $0.0 * unit, y: $0.1 * unit) })
        tip.closeSubpath()
        pointer.fill(tip, with: .color(amber))
    }

    /// The arrow of the runner. It is hollow without GPS, because the place is then the last known one.
    private func mark(at place: CGPoint, map: RouteMapTransform) {
        if isOff {
            context.fill(circle(place, radius: 12.5), with: .color(.black))
            context.stroke(circle(place, radius: 12.5), with: .color(Tokens.Watch.label.opacity(0.4)), lineWidth: 1 * unit)
        } else if guidance.hasSignal, !isDimmed {
            context.fill(circle(place, radius: 11.5), with: .color(RouteColour.ahead.opacity(0.18)))
        }
        var arrow = context
        arrow.translateBy(x: place.x, y: place.y)
        // The map turns to the course. A map with north up turns the arrow in its place.
        arrow.rotate(by: .degrees((guidance.courseDegrees ?? 0) - map.headingDegrees))
        var shape = Path()
        shape.addLines([(0, -9.5), (6.75, 6.5), (0, 2.75), (-6.75, 6.5)].map { CGPoint(x: $0.0 * unit, y: $0.1 * unit) })
        shape.closeSubpath()
        let white = GraphicsContext.Shading.color(Color.white.dimmed(isDimmed))
        if guidance.hasSignal {
            arrow.stroke(shape, with: .color(.black), style: StrokeStyle(lineWidth: 2.5 * unit, lineJoin: .round))
            arrow.fill(shape, with: white)
        } else {
            arrow.fill(shape, with: .color(.black))
            arrow.stroke(shape, with: white, style: StrokeStyle(lineWidth: 1.5 * unit, lineJoin: .round))
        }
    }

    /// The scale of the map: a bar of a round length with its label, above the bottom row at the left.
    /// A bar below one kilometer or one mile is in meters.
    private func scaleBar(metersPerPoint: Double) {
        let longest = 44 * unit * metersPerPoint
        let whole = [10.0, 5, 2, 1].map { $0 * distanceUnit.meters }
        guard let length = (whole + [500, 200, 100, 50]).first(where: { $0 <= longest }) else { return }
        let colour = Tokens.Watch.label.opacity(0.8).dimmed(isDimmed)
        let start = CGPoint(x: 13 * unit, y: size.height * 0.755)
        var bar = Path()
        bar.addLines([start, CGPoint(x: start.x + length / metersPerPoint, y: start.y)])
        context.stroke(bar, with: .color(colour), lineWidth: 1.5 * unit)
        let text = length >= distanceUnit.meters
            ? "\(WatchNumber.text(length / distanceUnit.meters)) \(distanceUnit.symbol.uppercased())" : "\(WatchNumber.text(length)) M"
        context.draw(
            Text(text).font(.system(size: 7.6 * unit, weight: .semibold, design: .monospaced)).foregroundStyle(colour),
            at: CGPoint(x: start.x, y: start.y - 3 * unit), anchor: .bottomLeading
        )
    }

    private func circle(_ centre: CGPoint, radius: CGFloat) -> Path {
        let radius = radius * unit
        return Path(ellipseIn: CGRect(x: centre.x - radius, y: centre.y - radius, width: radius * 2, height: radius * 2))
    }
}
