import LeveretCore
import SwiftUI

/// The run signature: olive pace bars above the line and heather heart rate bars below it.
struct RunSignatureView: View {
    let signature: RunSignature

    var body: some View {
        Canvas { context, size in
            let paces = signature.paceSecPerKm.map { $0 ?? 0 }.filter { $0 > 0 }
            let hearts = signature.heartRateBpm.compactMap { $0 }
            guard let fastest = paces.min(), let slowest = paces.max(), let low = hearts.min(), let high = hearts.max() else { return }
            let count = max(signature.paceSecPerKm.count, 1)
            let width = size.width / CGFloat(count)
            let middle = size.height / 2
            for index in 0..<count {
                let x = CGFloat(index) * width
                if let pace = signature.paceSecPerKm[index], pace > 0 {
                    let share = slowest > fastest ? (slowest - pace) / (slowest - fastest) : 0.5
                    let bar = (0.25 + 0.75 * share) * (middle - 1)
                    context.fill(Path(CGRect(x: x, y: middle - 1 - bar, width: max(1, width - 1), height: bar)), with: .color(Tokens.Colour.olive))
                }
                if index < signature.heartRateBpm.count, let heart = signature.heartRateBpm[index] {
                    let share = high > low ? (heart - low) / (high - low) : 0.5
                    let bar = (0.25 + 0.75 * share) * (middle - 1)
                    context.fill(Path(CGRect(x: x, y: middle + 1, width: max(1, width - 1), height: bar)), with: .color(Tokens.Colour.heartRateBar))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// The run signature of a list row: 40 rounded bars on each side of a line.
struct RowSignatureView: View {
    let signature: RunSignature

    static let size = CGSize(width: 104, height: 36)
    private static let barCount = 40
    /// The share of the reach of a bar for the lowest value, so each value has a visible bar.
    private static let lowestShare = 0.25

    var body: some View {
        Canvas { context, size in
            let middle = size.height / 2
            var axis = Path()
            axis.move(to: CGPoint(x: 0, y: middle))
            axis.addLine(to: CGPoint(x: size.width, y: middle))
            context.stroke(axis, with: .color(Tokens.Colour.signatureAxis), lineWidth: 1)
            // A high bar is a fast pace, so the pace counts as a speed.
            let speeds = signature.paceSecPerKm.map { pace in pace.flatMap { $0 > 0 ? 1 / $0 : nil } }
            draw(speeds, up: true, colour: Tokens.Colour.olive, size: size, in: context)
            draw(signature.heartRateBpm, up: false, colour: Tokens.Colour.heartRateBar, size: size, in: context)
        }
        .accessibilityHidden(true)
    }

    private func draw(_ values: [Double?], up: Bool, colour: Color, size: CGSize, in context: GraphicsContext) {
        let bars = SignatureBars.resampled(values, count: Self.barCount)
        let known = bars.compactMap { $0 }
        guard let low = known.min(), let high = known.max() else { return }
        let slot = size.width / CGFloat(bars.count)
        let line = min(1.7, slot * 0.65)
        // The round caps stay inside the frame and clear of the axis.
        let start: CGFloat = 2.4
        let reach = size.height / 2 - start - line / 2
        var path = Path()
        for (index, bar) in bars.enumerated() {
            guard let bar else { continue }
            let share = high > low ? (bar - low) / (high - low) : 0.5
            let length = reach * (Self.lowestShare + (1 - Self.lowestShare) * share)
            let x = (CGFloat(index) + 0.5) * slot
            let sign: CGFloat = up ? -1 : 1
            path.move(to: CGPoint(x: x, y: size.height / 2 + sign * start))
            path.addLine(to: CGPoint(x: x, y: size.height / 2 + sign * (start + length)))
        }
        context.stroke(path, with: .color(colour), style: StrokeStyle(lineWidth: line, lineCap: .round))
    }
}

/// The sizes of the marks on a route map: start, finish and distance.
enum RouteMarkStyle {
    /// The diameter of a distance mark.
    static let diameter: CGFloat = 17
    static let ring: CGFloat = 1
    static let numberSize: CGFloat = 11
    /// The diameter of the start and the finish.
    static let endDiameter: CGFloat = 20
    static let endRing: CGFloat = 2.5
    /// The diameter of the start and the finish on a small map without distance marks.
    static let smallDiameter: CGFloat = 9
    static let smallRing: CGFloat = 2

    /// The triangle of the start mark around `centre`. Its weight, not its box, is in the centre.
    static func startShape(centre: CGPoint) -> CGPath {
        let path = CGMutablePath()
        path.addLines(between: [
            CGPoint(x: centre.x - 2.6, y: centre.y - 4.4),
            CGPoint(x: centre.x + 4.4, y: centre.y),
            CGPoint(x: centre.x - 2.6, y: centre.y + 4.4),
        ])
        path.closeSubpath()
        return path
    }

    /// The square of the finish mark around `centre`.
    static func finishShape(centre: CGPoint) -> CGPath {
        CGPath(
            roundedRect: CGRect(x: centre.x - 3.5, y: centre.y - 3.5, width: 7, height: 7), cornerWidth: 1, cornerHeight: 1,
            transform: nil
        )
    }
}

/// A route as one smooth line with a start mark, a finish mark and numbered distance marks.
///
/// The map has distance marks when `unit` is set. Without it, the map is a small picture with a thin line.
/// `tones` gives a tone for each point, for example the step of a run at that point.
struct RouteMap: View {
    let points: [GeoPoint]
    /// The planned route, as a pale line under the route.
    var planned: [GeoPoint] = []
    var tones: [MapRouteTone] = []
    /// The colour at each point as `0xRRGGBB`, in place of the colour of its tone.
    var colours: [UInt32] = []
    var unit: DistanceUnitChoice?
    /// The parts of the map under the controls at its edges.
    var insets = EdgeInsets()

    @Environment(\.colorScheme) private var colorScheme

    private var theme: DesignTokens.Map.Theme { MapScheme(colorScheme).theme }

    var body: some View {
        Canvas { context, size in
            guard points.count > 1 else { return }
            let projection = RouteProjection(points + planned, size: size, insets: insets)
            let projected = points.map(projection.place)
            if planned.count > 1 {
                stroke(
                    planned.map(projection.place),
                    Color(hex: theme.planned).opacity(theme.plannedOpacity), width: DesignTokens.Map.plannedWidth, in: context
                )
            }
            if unit == nil {
                stroke(projected, Color(hex: theme.route), width: 3.5, in: context)
            } else {
                drawRoute(projected, in: context)
            }
            drawMarks(projected, projection: projection, in: context)
        }
        .background(Color(hex: theme.ground))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityLabel("Route map")
    }

    private func stroke(_ places: some Sequence<CGPoint>, _ colour: Color, width: Double, dash: [CGFloat] = [], in context: GraphicsContext) {
        var line = Path()
        line.addLines(Array(places))
        context.stroke(
            line, with: .color(colour), style: StrokeStyle(lineWidth: width, lineCap: dash.isEmpty ? .round : .butt, lineJoin: .round, dash: dash)
        )
    }

    /// Draws the outline, the casing and one line for each row of points with the same tone and colour, as in the map style.
    private func drawRoute(_ projected: [CGPoint], in context: GraphicsContext) {
        stroke(projected, Color(hex: theme.outline).opacity(theme.outlineOpacity), width: theme.outlineWidth, in: context)
        stroke(projected, Color(hex: theme.casing), width: DesignTokens.Map.casingWidth, in: context)
        let tones = tones.count == points.count ? tones : points.map { _ in .route }
        let colours = colours.count == points.count ? colours : tones.map(theme.colour)
        var start = 0
        for index in 1...tones.count where index == tones.count || tones[index] != tones[start] || colours[index] != colours[start] {
            let tone = tones[start]
            let width = tone == .easy ? DesignTokens.Map.easyWidth : DesignTokens.Map.lineWidth
            stroke(
                projected[max(start - 1, 0)..<index], Color(hex: colours[start]), width: width,
                dash: tone == .under ? [2 * width, 1.5 * width] : [], in: context
            )
            start = index
        }
    }

    /// Draws the start, the finish and the distance marks at places where they do not touch.
    private func drawMarks(_ projected: [CGPoint], projection: RouteProjection, in context: GraphicsContext) {
        guard let first = projected.first, let last = projected.last else { return }
        let isSmall = unit == nil
        let endDiameter = isSmall ? RouteMarkStyle.smallDiameter : RouteMarkStyle.endDiameter
        let endRing = isSmall ? RouteMarkStyle.smallRing : RouteMarkStyle.endRing
        let marks = unit.map { RouteMarks.distances(points, unit: $0) } ?? []
        let places = marks.map { projection.place($0.point) }
        let layout = RouteMarks.layout(start: first.place, finish: last.place, marks: places.map(\.place), diameter: endDiameter, spacing: 0)
        func disc(_ centre: CGPoint, _ width: CGFloat, ring: CGFloat, fill: Color, ink: Color) {
            let circle = Path(ellipseIn: CGRect(x: centre.x - width / 2, y: centre.y - width / 2, width: width, height: width))
            context.fill(circle, with: .color(fill))
            let inner = Path(ellipseIn: CGRect(x: centre.x - (width - ring) / 2, y: centre.y - (width - ring) / 2, width: width - ring, height: width - ring))
            context.stroke(inner, with: .color(ink), lineWidth: ring)
        }
        for index in layout.shown {
            disc(
                places[index], RouteMarkStyle.diameter, ring: RouteMarkStyle.ring, fill: Color(hex: theme.distanceFill),
                ink: Color(hex: theme.distanceRing).opacity(theme.distanceRingOpacity)
            )
            context.draw(
                Text("\(marks[index].number)").font(.system(size: RouteMarkStyle.numberSize, weight: .semibold))
                    .foregroundStyle(Color(hex: theme.distanceNumber)),
                at: places[index]
            )
        }
        let finish = CGPoint(layout.finish)
        let start = CGPoint(layout.start)
        disc(finish, endDiameter, ring: endRing, fill: Color(hex: theme.finishFill), ink: Color(hex: theme.finishInk))
        disc(start, endDiameter, ring: endRing, fill: Color(hex: theme.startFill), ink: Color(hex: theme.startInk))
        guard !isSmall else { return }
        context.fill(Path(RouteMarkStyle.finishShape(centre: finish)), with: .color(Color(hex: theme.finishInk)))
        context.fill(Path(RouteMarkStyle.startShape(centre: start)), with: .color(Color(hex: theme.startInk)))
    }
}

/// The equirectangular projection of a drawn map. It keeps the aspect ratio and puts all points in the free part of the view.
struct RouteProjection {
    private let north: Double
    private let west: Double
    private let shrink: Double
    private let origin: CGPoint
    /// The screen points in one degree of latitude.
    private let scale: Double

    init(_ points: [GeoPoint], size: CGSize, insets: EdgeInsets = EdgeInsets()) {
        let lats = points.map(\.lat)
        let lons = points.map(\.lon)
        let south = lats.min() ?? 0
        north = lats.max() ?? 0
        west = lons.min() ?? 0
        shrink = cos((south + north) / 2 * .pi / 180)
        let space: CGFloat = 14
        let width = max(0, size.width - insets.leading - insets.trailing - 2 * space)
        let height = max(0, size.height - insets.top - insets.bottom - 2 * space)
        let spanX = max(((lons.max() ?? 0) - west) * shrink, 1e-9)
        let spanY = max(north - south, 1e-9)
        scale = min(width / spanX, height / spanY)
        origin = CGPoint(
            x: insets.leading + space + (width - spanX * scale) / 2, y: insets.top + space + (height - spanY * scale) / 2
        )
    }

    /// The ground meters in one screen point, or 0 for a view without a size.
    var metersPerPoint: Double { scale > 0 ? 6_371_000 * .pi / 180 / scale : 0 }

    func place(_ point: GeoPoint) -> CGPoint {
        CGPoint(x: origin.x + (point.lon - west) * shrink * scale, y: origin.y + (north - point.lat) * scale)
    }

    func point(at place: CGPoint) -> GeoPoint {
        guard scale > 0 else { return GeoPoint(lat: north, lon: west) }
        return GeoPoint(lat: north - (place.y - origin.y) / scale, lon: west + (place.x - origin.x) / (shrink * scale))
    }
}

extension CGPoint {
    var place: RouteMarks.Place { RouteMarks.Place(x: x, y: y) }

    init(_ place: RouteMarks.Place) {
        self.init(x: place.x, y: place.y)
    }
}

/// A small line of values, scaled to its own range.
struct Sparkline: View {
    let values: [Double]
    var colour: Color = Tokens.Colour.olive
    /// A band of normal values, drawn behind the line.
    var band: ClosedRange<Double>?

    var body: some View {
        Canvas { context, size in
            guard values.count > 1 else { return }
            var low = values.min() ?? 0
            var high = values.max() ?? 1
            if let band {
                low = min(low, band.lowerBound)
                high = max(high, band.upperBound)
            }
            let span = max(high - low, 1e-9)
            func y(_ value: Double) -> CGFloat { size.height - 2 - (value - low) / span * (size.height - 4) }
            if let band {
                let rect = CGRect(x: 0, y: y(band.upperBound), width: size.width, height: y(band.lowerBound) - y(band.upperBound))
                context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(Tokens.Colour.olive.opacity(0.1)))
            }
            var path = Path()
            for (index, value) in values.enumerated() {
                let point = CGPoint(x: size.width * CGFloat(index) / CGFloat(values.count - 1), y: y(value))
                if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
            }
            context.stroke(path, with: .color(colour), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            if let last = values.last {
                let point = CGPoint(x: size.width, y: y(last))
                context.fill(Path(ellipseIn: CGRect(x: point.x - 2.5, y: point.y - 2.5, width: 5, height: 5)), with: .color(colour))
            }
        }
        .accessibilityHidden(true)
    }
}

/// A side view of a running shoe as a flat vector shape. The style follows the default family of the shoe.
struct ShoeSilhouette: View {
    enum Style { case daily, trail, racer }

    let style: Style
    var colour: Color = Tokens.Colour.deepOlive

    init(style: Style, colour: Color = Tokens.Colour.deepOlive) {
        self.style = style
        self.colour = colour
    }

    init(shoe: ShoeRecord) {
        if shoe.defaultFamilies.contains(.reps) || shoe.defaultFamilies.contains(.test) {
            style = .racer
        } else if shoe.model.lowercased().contains("speedgoat") || shoe.model.lowercased().contains("trail") {
            style = .trail
        } else {
            style = .daily
        }
        colour = shoe.isRetired ? Tokens.Colour.muted : Tokens.Colour.deepOlive
    }

    var body: some View {
        Canvas { context, size in
            let w = size.width
            let h = size.height
            let stack: CGFloat = style == .racer ? 0.3 : 0.24
            // The upper: from the heel collar over the instep to the toe.
            var upper = Path()
            upper.move(to: CGPoint(x: w * 0.06, y: h * (1 - stack)))
            upper.addCurve(to: CGPoint(x: w * 0.12, y: h * 0.22), control1: CGPoint(x: w * 0.03, y: h * 0.5), control2: CGPoint(x: w * 0.06, y: h * 0.26))
            upper.addLine(to: CGPoint(x: w * 0.3, y: h * 0.3))
            upper.addCurve(to: CGPoint(x: w * 0.6, y: h * 0.42), control1: CGPoint(x: w * 0.42, y: h * 0.36), control2: CGPoint(x: w * 0.52, y: h * 0.36))
            upper.addCurve(to: CGPoint(x: w * 0.97, y: h * (1 - stack)), control1: CGPoint(x: w * 0.8, y: h * 0.5), control2: CGPoint(x: w * 0.97, y: h * 0.56))
            upper.closeSubpath()
            context.fill(upper, with: .color(colour.opacity(0.85)))
            // The midsole: a thick rocker under the upper.
            var sole = Path()
            sole.move(to: CGPoint(x: w * 0.04, y: h * (1 - stack)))
            sole.addLine(to: CGPoint(x: w * 0.98, y: h * (1 - stack)))
            sole.addCurve(to: CGPoint(x: w * 0.84, y: h * 0.96), control1: CGPoint(x: w * 1.0, y: h * 0.86), control2: CGPoint(x: w * 0.94, y: h * 0.96))
            sole.addLine(to: CGPoint(x: w * 0.12, y: h * 0.96))
            sole.addCurve(to: CGPoint(x: w * 0.04, y: h * (1 - stack)), control1: CGPoint(x: w * 0.04, y: h * 0.96), control2: CGPoint(x: w * 0.02, y: h * 0.86))
            sole.closeSubpath()
            context.fill(sole, with: .color(Tokens.Colour.line))
            context.stroke(sole, with: .color(colour.opacity(0.5)), lineWidth: 1)
            // The lacing: three short strokes on the instep.
            for index in 0..<3 {
                let x = w * (0.34 + 0.07 * CGFloat(index))
                var lace = Path()
                lace.move(to: CGPoint(x: x, y: h * (0.36 + 0.02 * CGFloat(index))))
                lace.addLine(to: CGPoint(x: x + w * 0.04, y: h * (0.46 + 0.02 * CGFloat(index))))
                context.stroke(lace, with: .color(Tokens.Colour.surface), lineWidth: 1.5)
            }
            if style == .trail {
                for index in 0..<7 {
                    let x = w * (0.14 + 0.11 * CGFloat(index))
                    context.fill(Path(CGRect(x: x, y: h * 0.96, width: w * 0.05, height: h * 0.04)), with: .color(colour))
                }
            }
            if style == .racer {
                var plate = Path()
                plate.move(to: CGPoint(x: w * 0.1, y: h * 0.86))
                plate.addCurve(to: CGPoint(x: w * 0.92, y: h * 0.8), control1: CGPoint(x: w * 0.4, y: h * 0.9), control2: CGPoint(x: w * 0.7, y: h * 0.9))
                context.stroke(plate, with: .color(Tokens.Colour.ochre), lineWidth: 1.5)
            }
        }
        .accessibilityHidden(true)
    }
}
