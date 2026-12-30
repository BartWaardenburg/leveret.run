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

/// The sizes and the numbers of the marks on a route map: start, finish and distance.
enum RouteMarkStyle {
    /// The diameter of a mark on a map with distance marks.
    static let diameter: CGFloat = 16
    /// The diameter of the start and the finish on a small map without distance marks.
    static let smallDiameter: CGFloat = 9
    static let ring: CGFloat = 2
    static let numberSize: CGFloat = 9
}

/// A route as one smooth line with a start mark, a finish mark and numbered distance marks.
///
/// The map has distance marks when `unit` is set. `colours` gives a colour for each point, for example the step kind at that point of a run.
struct RouteMap: View {
    let points: [GeoPoint]
    /// The planned route, as a pale line under the route.
    var planned: [GeoPoint] = []
    var colours: [Color] = []
    var unit: DistanceUnitChoice?

    var body: some View {
        Canvas { context, size in
            guard points.count > 1 else { return }
            let projected = project(points, into: size.insetBy(by: 14), bounds: points + planned)
            if planned.count > 1 {
                var line = Path()
                line.addLines(project(planned, into: size.insetBy(by: 14), bounds: points + planned))
                context.stroke(line, with: .color(Tokens.Colour.muted.opacity(0.35)), style: StrokeStyle(lineWidth: 6, lineCap: .round, lineJoin: .round))
            }
            if colours.count == points.count {
                for index in 1..<projected.count {
                    var segment = Path()
                    segment.move(to: projected[index - 1])
                    segment.addLine(to: projected[index])
                    context.stroke(segment, with: .color(colours[index]), style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
                }
            } else {
                var line = Path()
                line.addLines(projected)
                context.stroke(line, with: .color(Tokens.Colour.olive), style: StrokeStyle(lineWidth: 3.5, lineCap: .round, lineJoin: .round))
            }
            drawMarks(projected, size: size, in: context)
        }
        .background(Tokens.Colour.sand)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityLabel("Route map")
    }

    /// Draws the start, the finish and the distance marks at places where they do not touch.
    private func drawMarks(_ projected: [CGPoint], size: CGSize, in context: GraphicsContext) {
        guard let first = projected.first, let last = projected.last else { return }
        let diameter = unit == nil ? RouteMarkStyle.smallDiameter : RouteMarkStyle.diameter
        let marks = unit.map { RouteMarks.distances(points, unit: $0) } ?? []
        let places = project(marks.map(\.point), into: size.insetBy(by: 14), bounds: points + planned)
        let layout = RouteMarks.layout(start: first.place, finish: last.place, marks: places.map(\.place), diameter: diameter)
        func disc(_ centre: CGPoint, _ width: CGFloat) -> Path {
            Path(ellipseIn: CGRect(x: centre.x - width / 2, y: centre.y - width / 2, width: width, height: width))
        }
        for index in layout.shown {
            context.fill(disc(places[index], diameter), with: .color(Tokens.Colour.ink))
            context.draw(
                Text("\(marks[index].number)").font(.system(size: RouteMarkStyle.numberSize, weight: .bold)).foregroundStyle(Tokens.Colour.surface),
                at: places[index]
            )
        }
        for place in [layout.finish, layout.start] {
            context.fill(disc(CGPoint(place), diameter), with: .color(Tokens.Colour.ink))
            context.fill(disc(CGPoint(place), diameter - 2 * RouteMarkStyle.ring), with: .color(Tokens.Colour.surface))
        }
        context.fill(disc(CGPoint(layout.start), diameter / 2.6), with: .color(Tokens.Colour.olive))
    }

    /// Projects the points into `rect` with an equirectangular projection that keeps the aspect ratio.
    ///
    /// `bounds` are the points that fill `rect`, or `nil` for the points themselves.
    private func project(_ points: [GeoPoint], into rect: CGRect, bounds: [GeoPoint]? = nil) -> [CGPoint] {
        let lats = (bounds ?? points).map(\.lat)
        let lons = (bounds ?? points).map(\.lon)
        let minLat = lats.min() ?? 0, maxLat = lats.max() ?? 0
        let minLon = lons.min() ?? 0, maxLon = lons.max() ?? 0
        let scaleLon = cos((minLat + maxLat) / 2 * .pi / 180)
        let spanX = max((maxLon - minLon) * scaleLon, 1e-9)
        let spanY = max(maxLat - minLat, 1e-9)
        let scale = min(rect.width / spanX, rect.height / spanY)
        let offsetX = rect.minX + (rect.width - spanX * scale) / 2
        let offsetY = rect.minY + (rect.height - spanY * scale) / 2
        return points.map { point in
            CGPoint(x: offsetX + (point.lon - minLon) * scaleLon * scale, y: offsetY + (maxLat - point.lat) * scale)
        }
    }
}

extension CGPoint {
    var place: RouteMarks.Place { RouteMarks.Place(x: x, y: y) }

    init(_ place: RouteMarks.Place) {
        self.init(x: place.x, y: place.y)
    }
}

private extension CGSize {
    func insetBy(by inset: CGFloat) -> CGRect {
        CGRect(x: inset, y: inset, width: max(0, width - inset * 2), height: max(0, height - inset * 2))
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
