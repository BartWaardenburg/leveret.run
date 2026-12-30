import Foundation

/// One chevron on the route ahead, in screen points.
public struct RouteChevron: Hashable, Sendable {
    public let x: Double
    public let y: Double
    /// The direction of the route in radians, clockwise from the right side of the screen.
    public let angle: Double

    public init(x: Double, y: Double, angle: Double) {
        self.x = x
        self.y = y
        self.angle = angle
    }
}

/// The places of the chevrons that show the direction of the route ahead.
public enum RouteChevrons {
    /// The largest number of chevrons on one map.
    public static let maximumCount = 40
    /// The shortest distance in points from a chevron to a mark on the reference screen.
    public static let clearancePt = 14.0
    /// The distance in points on the reference screen within which two opposite chevrons cover each other.
    public static let opposedPt = 6.5
    /// Two directions with a cosine below this value are opposite.
    private static let opposedCosine = -0.9

    /// Returns a chevron at `firstPt` along the route ahead and at each next `spacingPt`, in the order of the route.
    ///
    /// `ahead` starts at the runner. A place within `clearancePt` of a point in `marks` gets no chevron, and the places
    /// after it do not move. With `visible`, a place outside that part of the screen gets no chevron and does not
    /// count for ``maximumCount``. A part of the route that comes back on the screen then keeps its chevrons.
    /// On an out-and-back, a chevron within `opposedPt` of an earlier one with the opposite direction is left out.
    /// With more than ``maximumCount`` places, the first ones along the route stay.
    public static func places(
        ahead: [RoutePoint], transform: RouteMapTransform, spacingPt: Double, firstPt: Double,
        marks: [RoutePoint] = [], clearancePt: Double = clearancePt, opposedPt: Double = opposedPt,
        visible: RouteBounds? = nil
    ) -> [RouteChevron] {
        guard let first = ahead.first, spacingPt > 0, firstPt >= 0 else { return [] }
        let affine = transform.affine
        var chevrons: [RouteChevron] = []
        var start = affine.apply(first)
        var covered = 0.0
        var next = firstPt
        for point in ahead.dropFirst() {
            let end = affine.apply(point)
            let length = start.distance(to: end)
            guard length > 0 else { continue }
            let angle = atan2(end.y - start.y, end.x - start.x)
            while next <= covered + length {
                let share = (next - covered) / length
                let place = RoutePoint(x: start.x + (end.x - start.x) * share, y: start.y + (end.y - start.y) * share)
                next += spacingPt
                if let visible, !visible.intersects(center: place, radiusM: 0) { continue }
                if marks.contains(where: { $0.distance(to: place) < clearancePt }) { continue }
                let isCovered = chevrons.contains {
                    RoutePoint(x: $0.x, y: $0.y).distance(to: place) <= opposedPt && cos($0.angle - angle) < opposedCosine
                }
                if isCovered { continue }
                chevrons.append(RouteChevron(x: place.x, y: place.y, angle: angle))
                if chevrons.count == maximumCount { return chevrons }
            }
            covered += length
            start = end
        }
        return chevrons
    }
}
