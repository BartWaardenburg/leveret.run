import LeveretCore
import SwiftUI

/// The workout strip: one block for each step on a time axis.
///
/// A work block is full height, a warm-up or a cool-down is two thirds, and a recovery is under half, so the
/// rhythm of the workout reads at a glance. `progress` draws a needle at a share of the strip.
struct WorkoutStrip: View {
    let steps: [PreparedStep]
    var height: CGFloat = 28
    var progress: Double?

    var body: some View {
        Canvas { context, size in
            let fractions = WorkoutStripLayout.fractions(steps)
            let gap: CGFloat = fractions.count > 24 ? 1 : 2
            for (step, fraction) in zip(steps, fractions) {
                let x = size.width * fraction.start
                let width = max(1, size.width * fraction.width - gap)
                let share: CGFloat = switch step.kind {
                case .work: 1
                case .warmUp, .coolDown: 0.66
                case .recovery: 0.42
                }
                let rect = CGRect(x: x, y: size.height * (1 - share), width: width, height: size.height * share)
                context.fill(Path(roundedRect: rect, cornerRadius: 2.5), with: .color(step.kind.colour))
            }
            if let progress {
                let x = size.width * min(1, max(0, progress))
                context.fill(Path(CGRect(x: x - 1, y: -3, width: 2, height: size.height + 6)), with: .color(Tokens.Colour.ink))
            }
        }
        .frame(height: height)
        .accessibilityLabel(WorkoutStripLayout.structureLine(steps))
    }
}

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
                    context.fill(Path(CGRect(x: x, y: middle + 1, width: max(1, width - 1), height: bar)), with: .color(Tokens.Colour.heather))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// A route as one smooth line with a start mark, a finish mark and kilometre marks.
///
/// `colours` gives a colour for each point, for example the step kind at that point of a run.
struct RouteMap: View {
    let points: [GeoPoint]
    var colours: [Color] = []
    var showKilometres = true

    var body: some View {
        Canvas { context, size in
            guard points.count > 1 else { return }
            let projected = project(points, into: size.insetBy(by: 14))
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
            if showKilometres {
                var covered = 0.0
                var nextMark = 1000.0
                for index in 1..<points.count {
                    covered += RoutePolyline.distanceM(points[index - 1], points[index])
                    if covered >= nextMark {
                        let point = projected[index]
                        context.fill(Path(ellipseIn: CGRect(x: point.x - 2.5, y: point.y - 2.5, width: 5, height: 5)), with: .color(Tokens.Colour.surface))
                        context.stroke(Path(ellipseIn: CGRect(x: point.x - 2.5, y: point.y - 2.5, width: 5, height: 5)), with: .color(Tokens.Colour.ink), lineWidth: 1)
                        nextMark += 1000
                    }
                }
            }
            if let start = projected.first {
                context.fill(Path(ellipseIn: CGRect(x: start.x - 6, y: start.y - 6, width: 12, height: 12)), with: .color(Tokens.Colour.olive))
                context.stroke(Path(ellipseIn: CGRect(x: start.x - 6, y: start.y - 6, width: 12, height: 12)), with: .color(.white), lineWidth: 2)
            }
            if let finish = projected.last {
                let rect = CGRect(x: finish.x - 5, y: finish.y - 5, width: 10, height: 10)
                context.fill(Path(rect), with: .color(Tokens.Colour.ink))
                context.stroke(Path(rect), with: .color(.white), lineWidth: 2)
            }
        }
        .background(Tokens.Colour.sand)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityLabel("Route map")
    }

    /// Projects the points into `rect` with an equirectangular projection that keeps the aspect ratio.
    private func project(_ points: [GeoPoint], into rect: CGRect) -> [CGPoint] {
        let lats = points.map(\.lat)
        let lons = points.map(\.lon)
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

/// The Leveret A1 heavy-track mark from `design/logo-final/leveret-mark.svg`, on a light ground.
///
/// Three filled tracks share one centre on the baseline: the inner arch and two ear tracks.
struct LeveretLogo: View {
    var body: some View {
        Canvas { context, size in
            let centre = (x: 23.46, y: 58.07)
            let scale = min(size.width, size.height) / 64
            func point(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: x * scale, y: y * scale) }
            func polar(_ radius: Double, _ degrees: Double) -> CGPoint {
                let angle = degrees * .pi / 180
                return point(centre.x + radius * cos(angle), centre.y - radius * sin(angle))
            }
            func arc(_ path: inout Path, radius: Double, from start: Double, to end: Double) {
                for step in 0...32 {
                    path.addLine(to: polar(radius, start + (end - start) * Double(step) / 32))
                }
            }
            func arch(inner: Double, outer: Double) -> Path {
                var path = Path()
                path.move(to: polar(outer, 0))
                arc(&path, radius: outer, from: 0, to: 180)
                arc(&path, radius: inner, from: 180, to: 0)
                path.closeSubpath()
                return path
            }
            func earTrack(inner: Double, outer: Double, bend: Double, ear: Double) -> Path {
                let angle = bend * .pi / 180
                let width = outer - inner
                let middle = (inner + outer) / 2
                let direction = (x: -sin(angle), y: -cos(angle))
                let normal = (x: cos(angle), y: -sin(angle))
                let tip = (x: centre.x + middle * cos(angle) + ear * direction.x, y: centre.y - middle * sin(angle) + ear * direction.y)
                var path = Path()
                path.move(to: polar(outer, 0))
                arc(&path, radius: outer, from: 0, to: bend)
                for step in 0...16 {
                    let turn = Double.pi * Double(step) / 16
                    path.addLine(to: point(
                        tip.x + width / 2 * (normal.x * cos(turn) + direction.x * sin(turn)),
                        tip.y + width / 2 * (normal.y * cos(turn) + direction.y * sin(turn))
                    ))
                }
                arc(&path, radius: inner, from: bend, to: 0)
                path.closeSubpath()
                return path
            }
            context.fill(arch(inner: 8.86, outer: 19.27), with: .color(Tokens.Colour.deepOlive))
            context.fill(earTrack(inner: 22.35, outer: 28.91, bend: 66, ear: 31.31), with: .color(Tokens.Colour.olive))
            context.fill(earTrack(inner: 31.99, outer: 38.54, bend: 40, ear: 34.21), with: .color(Color(hex: 0x6E7A4C)))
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
