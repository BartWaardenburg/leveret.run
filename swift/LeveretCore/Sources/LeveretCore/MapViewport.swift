import Foundation

/// The free part of a map between the controls on it, in screen points.
public struct MapViewport: Hashable, Sendable {
    public let left: Double
    public let top: Double
    public let right: Double
    public let bottom: Double

    /// The space between a point and the edge after the map moves to it.
    public static let marginPt = 48.0

    public init(left: Double, top: Double, right: Double, bottom: Double) {
        self.left = left
        self.top = top
        self.right = right
        self.bottom = bottom
    }

    /// How far the middle of the map moves to bring `place` back in view, or `nil` for a place in view.
    ///
    /// The move ends with `place` at ``marginPt`` inside the edge that it passed. A free part without space for the margins
    /// gets `place` in its middle.
    public func shift(for place: RouteMarks.Place) -> RouteMarks.Place? {
        guard place.x < left || place.x > right || place.y < top || place.y > bottom else { return nil }
        return RouteMarks.Place(x: Self.shift(place.x, left, right), y: Self.shift(place.y, top, bottom))
    }

    private static func shift(_ value: Double, _ low: Double, _ high: Double) -> Double {
        guard high - low > 2 * marginPt else { return value - (low + high) / 2 }
        return value - min(high - marginPt, max(low + marginPt, value))
    }
}
