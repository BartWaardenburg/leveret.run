import Foundation

/// Visual style rules for drawing a `RoutePack` under the route line on Apple Watch.
public enum RoutePackStyle {
    /// The reference screen width in points that stroke widths are authored against.
    public static let referenceWidthPt: Double = 205
    /// The opacity applied to visible ground classes in always-on (dimmed) mode.
    public static let dimmedOpacity: Double = 0.55

    /// Back-to-front draw order for the 7 ground classes.
    public static let drawOrder: [RoutePackClass] = [
        .waterArea,
        .woods,
        .open,
        .waterLine,
        .roadMinor,
        .path,
        .roadMajor,
    ]

    /// The exact sRGB hex colour for each ground class against `#000000`.
    public static func hexColor(of kind: RoutePackClass) -> String {
        switch kind {
        case .waterArea: "#102A38"
        case .waterLine: "#245068"
        case .woods: "#1C2E16"
        case .open: "#261C23"
        case .roadMajor: "#4A514B"
        case .roadMinor: "#30362F"
        case .path: "#8A8168"
        }
    }

    /// Converts an off-route auto-fit scale in meters per point to the equivalent span on the 205-point reference screen.
    ///
    /// Use this helper only for the off-route auto-fit case. Fixed zooms must pass `zoom.spanM` directly.
    public static func spanM(metersPerPoint: Double) -> Double {
        metersPerPoint * referenceWidthPt
    }

    /// Returns the ground classes that are visible for the given map state.
    public static func visibleClasses(
        spanM: Double, isWholeRoute: Bool = false, isDimmed: Bool = false
    ) -> Set<RoutePackClass> {
        var visible = Set<RoutePackClass>()
        for kind in RoutePackClass.allCases where width(of: kind, spanM: spanM, isWholeRoute: isWholeRoute, isDimmed: isDimmed) != nil {
            visible.insert(kind)
        }
        return visible
    }

    /// Returns the level of detail to query for the current map mode.
    public static func lod(isWholeRoute: Bool) -> UInt8 {
        isWholeRoute ? RoutePack.overviewLOD : RoutePack.detailLOD
    }

    /// Returns the stroke width in points on the 205-point screen, `0` for a visible filled polygon class, or `nil` when hidden.
    ///
    /// When `isWholeRoute` is `false`, `spanM` rounds down to the nearest fixed zoom column (300 m, 600 m, 1.2 km, or 2.4 km).
    /// When `isDimmed` is `true`, only `path` and `roadMajor` remain visible when they would be visible in active mode.
    public static func width(
        of kind: RoutePackClass, spanM: Double, isWholeRoute: Bool = false, isDimmed: Bool = false
    ) -> Double? {
        if isDimmed {
            guard kind == .path || kind == .roadMajor else { return nil }
        }

        if isWholeRoute {
            switch kind {
            case .waterArea, .woods: return 0
            case .roadMajor: return 1.5
            case .open, .waterLine, .roadMinor, .path: return nil
            }
        }

        let column = zoomColumn(for: spanM)
        switch kind {
        case .waterArea, .woods:
            return 0
        case .open:
            return column == .zoom2400 ? nil : 0
        case .waterLine:
            switch column {
            case .zoom300: return 2.0
            case .zoom600: return 1.5
            case .zoom1200: return 1.5
            case .zoom2400: return 1.0
            }
        case .roadMinor:
            switch column {
            case .zoom300: return 3.0
            case .zoom600: return 2.0
            case .zoom1200: return 1.5
            case .zoom2400: return nil
            }
        case .path:
            switch column {
            case .zoom300: return 1.75
            case .zoom600: return 1.25
            case .zoom1200: return 1.0
            case .zoom2400: return 0.75
            }
        case .roadMajor:
            switch column {
            case .zoom300: return 5.0
            case .zoom600: return 3.5
            case .zoom1200: return 3.0
            case .zoom2400: return 2.0
            }
        }
    }

    /// The colour of the edge of a water area, the same as a stream.
    public static var shorelineHexColor: String { hexColor(of: .waterLine) }

    /// Returns the visible width in points of the edge of a water area, or `nil` without an edge.
    ///
    /// The 300 m, 600 m and 1.2 km columns have an edge. The always-on screen draws no water.
    public static func shorelineWidth(spanM: Double, isWholeRoute: Bool = false, isDimmed: Bool = false) -> Double? {
        guard !isWholeRoute, !isDimmed, zoomColumn(for: spanM) != .zoom2400 else { return nil }
        return 1
    }

    /// Returns the distance in points between two chevrons on the route ahead.
    public static func chevronSpacing(spanM: Double, isWholeRoute: Bool = false) -> Double {
        isWholeRoute || zoomColumn(for: spanM) == .zoom2400 ? 40 : 28
    }

    /// Returns the draw opacity for a class (`0.55` in always-on mode, `1.0` in active mode, or `0` when hidden).
    public static func opacity(
        of kind: RoutePackClass, spanM: Double, isWholeRoute: Bool = false, isDimmed: Bool = false
    ) -> Double {
        guard width(of: kind, spanM: spanM, isWholeRoute: isWholeRoute, isDimmed: isDimmed) != nil else { return 0 }
        return isDimmed ? dimmedOpacity : 1.0
    }

    private enum ZoomColumn {
        case zoom300
        case zoom600
        case zoom1200
        case zoom2400
    }

    private static func zoomColumn(for spanM: Double) -> ZoomColumn {
        if spanM < 600 { return .zoom300 }
        if spanM < 1_200 { return .zoom600 }
        if spanM < 2_400 { return .zoom1200 }
        return .zoom2400
    }
}
