import Foundation

/// A numbered distance mark on a route.
public struct RouteDistanceMark: Hashable, Sendable {
    /// The whole kilometers or miles from the start.
    public let number: Int
    public let point: GeoPoint

    public init(number: Int, point: GeoPoint) {
        self.number = number
        self.point = point
    }
}

/// The start, the finish and the numbered distance marks of a route map.
public enum RouteMarks {
    /// The largest number of distance marks on one map.
    public static let maximumCount = 6

    /// Returns a mark at each whole `unit`, or at each 2, 5 or 10 units on a longer route.
    ///
    /// Each mark stands at its exact distance on the line between two points.
    public static func distances(_ points: [GeoPoint], unit: DistanceUnitChoice) -> [RouteDistanceMark] {
        let length = RoutePolyline.lengthM(points)
        guard length >= unit.meters else { return [] }
        let step = step(units: length / unit.meters)
        var marks: [RouteDistanceMark] = []
        var covered = 0.0
        var next = step
        for (from, to) in zip(points, points.dropFirst()) {
            let segment = RoutePolyline.distanceM(from, to)
            while segment > 0, Double(next) * unit.meters <= covered + segment {
                let share = (Double(next) * unit.meters - covered) / segment
                marks.append(RouteDistanceMark(number: next, point: GeoPoint(
                    lat: from.lat + (to.lat - from.lat) * share,
                    lon: from.lon + (to.lon - from.lon) * share
                )))
                next += step
            }
            covered += segment
        }
        return marks
    }

    private static func step(units: Double) -> Int {
        var magnitude = 1
        while true {
            for factor in [1, 2, 5] where units / Double(factor * magnitude) < Double(maximumCount + 1) {
                return factor * magnitude
            }
            magnitude *= 10
        }
    }

    /// A place on the screen in points.
    public struct Place: Hashable, Sendable {
        public var x: Double
        public var y: Double

        public init(x: Double, y: Double) {
            self.x = x
            self.y = y
        }

        fileprivate func distance(to other: Place) -> Double {
            ((x - other.x) * (x - other.x) + (y - other.y) * (y - other.y)).squareRoot()
        }
    }

    /// The places of the marks on the screen.
    public struct Layout: Hashable, Sendable {
        public let start: Place
        public let finish: Place
        /// The indices of the distance marks that touch no other mark.
        public let shown: [Int]
    }

    /// Returns places where no two marks of `diameter` points touch.
    ///
    /// The start and the finish of a loop share one point, so they move apart to both sides of it.
    /// A distance mark that touches the start, the finish or an earlier mark is left out.
    public static func layout(start: Place, finish: Place, marks: [Place], diameter: Double, spacing: Double = 2) -> Layout {
        let needed = diameter + spacing
        let gap = start.distance(to: finish)
        var first = start
        var last = finish
        if gap < needed {
            let unitX = gap > 0.01 ? (finish.x - start.x) / gap : 1
            let unitY = gap > 0.01 ? (finish.y - start.y) / gap : 0
            let shift = (needed - gap) / 2
            first = Place(x: start.x - unitX * shift, y: start.y - unitY * shift)
            last = Place(x: finish.x + unitX * shift, y: finish.y + unitY * shift)
        }
        var kept = [first, last]
        var shown: [Int] = []
        for (index, mark) in marks.enumerated() where kept.allSatisfy({ $0.distance(to: mark) >= needed - 0.001 }) {
            kept.append(mark)
            shown.append(index)
        }
        return Layout(start: first, finish: last, shown: shown)
    }
}
