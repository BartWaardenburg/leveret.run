import LeveretCore
import SwiftUI

/// The colour scheme of a map: the style file of the base map, and the colours of the route and its marks.
enum MapScheme: String, Hashable, Sendable {
    case light
    case dark

    init(_ scheme: ColorScheme) {
        self = scheme == .dark ? .dark : .light
    }

    var theme: DesignTokens.Map.Theme {
        switch self {
        case .light: DesignTokens.Map.light
        case .dark: DesignTokens.Map.dark
        }
    }
}

extension DesignTokens.Map.Theme {
    /// The colour of a route line in `tone`, the same as in the map style.
    func colour(of tone: MapRouteTone) -> UInt32 {
        switch tone {
        case .easy: easy
        case .inTarget: inTarget
        case .run: run
        case .over: over
        case .under: under
        case .route: route
        }
    }
}
