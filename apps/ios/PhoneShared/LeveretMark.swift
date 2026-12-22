import LeveretCore
import SwiftUI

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
