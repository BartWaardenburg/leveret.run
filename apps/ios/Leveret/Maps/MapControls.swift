import LeveretCore
import SwiftUI

/// The colours of the controls on a map, from the map boards of the Paper file.
enum MapChrome {
    static let ground = Tokens.tone(0xFFFFFF, opacity: 0.9, dark: 0x1D1B17, darkOpacity: 0.9)
    static let ink = Tokens.tone(DesignTokens.Palette.ink, dark: 0xEDE6D8)
    static let muted = Tokens.tone(DesignTokens.Palette.muted, dark: 0x9A917F)
    /// The text on a control filled with `ink`.
    static let paper = Tokens.tone(DesignTokens.Palette.paper, dark: 0x0E0D0B)
    static let scaleBar = Tokens.tone(DesignTokens.Palette.ink, dark: 0xE3D6C1)
    static let tick = Tokens.tone(DesignTokens.Palette.tick, dark: 0x5A554A)
    static let well = Tokens.tone(DesignTokens.Palette.well, dark: 0x2A2823)
    static let segment = Tokens.tone(0xFFFFFF, dark: 0x3A372F)
    static let needle = Tokens.Colour.deepHeather
    static let power = Tokens.tone(DesignTokens.Palette.deepOlive, dark: 0xB6D47A)
    static let heart = Tokens.tone(0xA9749B, dark: 0xE3A6CF)
}

extension View {
    /// The glass ground of a control on a map.
    func mapGlass(in shape: some Shape, interactive: Bool = true) -> some View {
        glassEffect(.regular.tint(MapChrome.ground).interactive(interactive), in: shape)
    }
}

/// The line icons of the map controls.
struct MapIcon: Shape {
    enum Kind { case expand, close, fit, locate }

    let kind: Kind

    /// The side of the square that the coordinates of the icon use.
    private var side: CGFloat { kind == .locate ? 18 : 16 }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        func line(_ points: (CGFloat, CGFloat)...) { path.addLines(points.map { CGPoint(x: $0.0, y: $0.1) }) }
        switch kind {
        case .expand:
            line((9.5, 2), (14, 2), (14, 6.5))
            line((14, 2), (9, 7))
            line((6.5, 14), (2, 14), (2, 9.5))
            line((2, 14), (7, 9))
        case .close:
            line((3, 3), (13, 13))
            line((13, 3), (3, 13))
        case .fit:
            line((2, 5.5), (2, 2), (5.5, 2))
            line((10.5, 2), (14, 2), (14, 5.5))
            line((14, 10.5), (14, 14), (10.5, 14))
            line((5.5, 14), (2, 14), (2, 10.5))
            path.move(to: CGPoint(x: 5.2, y: 9.6))
            path.addCurve(to: CGPoint(x: 8, y: 6), control1: CGPoint(x: 5.8, y: 7.2), control2: CGPoint(x: 6.8, y: 6))
            path.addCurve(to: CGPoint(x: 10.8, y: 7.2), control1: CGPoint(x: 9.2, y: 6), control2: CGPoint(x: 9.6, y: 7.6))
        case .locate:
            line((15, 3), (3.5, 7.8), (8.2, 9.7), (10.1, 14.5))
            path.closeSubpath()
        }
        return path.applying(CGAffineTransform(scaleX: rect.width / side, y: rect.height / side))
    }
}

/// A round glass button on a map. Its touch area is at least 44 by 44 points.
struct MapButton<Icon: View>: View {
    let label: String
    var diameter: CGFloat = PhoneLayout.touchTarget
    let action: () -> Void
    @ViewBuilder let icon: Icon

    var body: some View {
        Button(action: action) {
            icon
                .frame(width: diameter, height: diameter)
                .mapGlass(in: .circle)
                .frame(width: max(diameter, PhoneLayout.touchTarget), height: max(diameter, PhoneLayout.touchTarget))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

extension MapButton where Icon == AnyView {
    /// A button with a line icon of `size` points.
    init(_ label: String, icon kind: MapIcon.Kind, size: CGFloat, line: CGFloat, diameter: CGFloat = PhoneLayout.touchTarget, action: @escaping () -> Void) {
        self.init(label: label, diameter: diameter, action: action) {
            AnyView(
                MapIcon(kind: kind)
                    .stroke(MapChrome.ink, style: StrokeStyle(lineWidth: line, lineCap: .round, lineJoin: .round))
                    .frame(width: size, height: size)
            )
        }
    }
}

/// The compass needle. Its coloured half points to the north.
struct CompassNeedle: View {
    let heading: Double

    var body: some View {
        ZStack {
            half(tip: 3.5).fill(MapChrome.needle)
            half(tip: 18.5).fill(MapChrome.tick)
        }
        .frame(width: 22, height: 22)
        .rotationEffect(.degrees(-heading))
    }

    private func half(tip: CGFloat) -> Path {
        Path { path in
            path.addLines([CGPoint(x: 11, y: tip), CGPoint(x: 13.6, y: 11), CGPoint(x: 8.4, y: 11)])
            path.closeSubpath()
        }
    }
}

/// The scale bar of a map: a round distance over a bracket of that length.
struct MapScaleBarView: View {
    let camera: MapCamera
    let unit: DistanceUnitChoice

    var body: some View {
        if let bar = MapScaleBar(metersPerPoint: camera.metersPerPoint, unit: unit) {
            VStack(alignment: .leading, spacing: 2) {
                Text(bar.text)
                    .scaledFont(11, weight: .medium)
                    .tracking(0.88)
                    .textCase(.uppercase)
                    .foregroundStyle(MapChrome.muted)
                Bracket()
                    .stroke(MapChrome.scaleBar, lineWidth: 1.5)
                    .frame(width: bar.widthPt, height: 4)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    /// The left, bottom and right side of a box, with the line inside the box.
    private struct Bracket: Shape {
        func path(in rect: CGRect) -> Path {
            let box = rect.insetBy(dx: 0.75, dy: 0.75)
            return Path { path in
                path.addLines([
                    CGPoint(x: box.minX, y: rect.minY), CGPoint(x: box.minX, y: box.maxY),
                    CGPoint(x: box.maxX, y: box.maxY), CGPoint(x: box.maxX, y: rect.minY),
                ])
            }
        }
    }
}

/// The steps of a lens. The four breaks of a measured lens stand between its five colours.
struct LensLegend: View {
    let bands: RouteLensBands
    let theme: DesignTokens.Map.Theme
    let unit: DistanceUnitChoice
    let scale: PowerScale

    var body: some View {
        let steps = bands.steps(in: theme, unit: unit, watts: scale.number)
        Group {
            if bands.measure == .target {
                HStack(spacing: 12) {
                    ForEach(steps, id: \.self) { step in
                        HStack(spacing: 5) {
                            swatch(step)
                            Text(step.name)
                        }
                    }
                }
            } else {
                let texts = bands.breakTexts(unit: unit, watts: scale.number)
                HStack(spacing: 5) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                        swatch(step)
                        if index < texts.count { Text(texts[index]) }
                    }
                    Text(symbol).foregroundStyle(MapChrome.muted)
                }
            }
        }
        .scaledFont(11, weight: .medium)
        .foregroundStyle(MapChrome.ink)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        // Above this size, the breaks of a lens do not fit next to each other.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 10)
        .frame(minHeight: 26)
        .mapGlass(in: .rect(cornerRadius: 8), interactive: false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(bands.lens.title) colours")
        .accessibilityValue(steps.map(\.name).joined(separator: ", ") + (symbol.isEmpty ? "" : " \(symbol)"))
    }

    private var symbol: String {
        switch bands.measure {
        case .target: ""
        case .percentOfCp: "% CP"
        case .watts: scale.unit
        case .metersPerSecond: unit.paceSymbol
        case .beatsPerMinute: "bpm"
        case .gradePercent: "%"
        }
    }

    private func swatch(_ step: RouteLensBands.Step) -> some View {
        HStack(spacing: 3) {
            ForEach(0..<(step.isDashed ? 2 : 1), id: \.self) { _ in
                RoundedRectangle(cornerRadius: step.isDashed ? 0 : 2).fill(Color(hex: step.colour))
            }
        }
        .frame(width: 14, height: 4)
    }
}
