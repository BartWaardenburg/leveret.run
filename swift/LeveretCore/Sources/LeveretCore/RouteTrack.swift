import Foundation

/// The samples of a run or a saved route on one index, for the map, the charts and the elevation strip.
///
/// A point that the runner selects on one of these views is a sample index, so each view shows the same point.
/// Each column has one value for each sample.
public struct RouteTrack: Hashable, Sendable {
    /// The seconds from the start. A saved route has none, so the array is empty.
    public let elapsedSec: [Double]
    /// The distance from the start. The values never decrease.
    public let distanceM: [Double]
    public let positions: [GeoPoint?]
    public let powerW: [Double?]
    public let heartRateBpm: [Double?]
    public let speedMps: [Double?]
    public let elevationM: [Double?]
    /// The grade in percent over ``gradeWindowM``.
    public let gradePct: [Double?]
    /// The sample index of each point of ``line``.
    public let lineIndices: [Int]
    /// The positions of the samples that have one, in order.
    public let line: [GeoPoint]

    /// The length of the window for the grade, in meters.
    public static let gradeWindowM = 30.0
    /// The length of the window for the mean of a measured value, in seconds.
    public static let meanWindowSec = 10.0

    public var count: Int { distanceM.count }
    public var lengthM: Double { distanceM.last ?? 0 }

    /// Makes the track of a run from its sample columns. A column with another length than `elapsedSec` counts as absent.
    public init(
        elapsedSec: [Double], powerW: [Double?] = [], heartRateBpm: [Double?] = [], speedMps: [Double?] = [], elevationM: [Double?] = [],
        distanceM: [Double?] = [], positions: [GeoPoint?] = []
    ) {
        let count = elapsedSec.count
        func column<Value>(_ values: [Value?]) -> [Value?] {
            values.count == count ? values : Array(repeating: nil, count: count)
        }
        func finite(_ values: [Double?]) -> [Double?] { column(values).map { $0.flatMap { $0.isFinite ? $0 : nil } } }
        let speeds = finite(speedMps)
        let places = column(positions)
        self.init(
            elapsedSec: elapsedSec, distanceM: Self.distances(finite(distanceM), positions: places, speeds: speeds, elapsedSec: elapsedSec),
            positions: places, powerW: finite(powerW), heartRateBpm: finite(heartRateBpm), speedMps: speeds, elevationM: finite(elevationM)
        )
    }

    /// Makes the track of a saved route: each point of its line and each sample of its elevation profile, in order of distance.
    ///
    /// The profile can have another length than the line, because each has its own rounding. The profile then stretches to the line.
    public init(line: [GeoPoint], profileDistanceM: [Double] = [], profileElevationM: [Double] = []) {
        var along: [Double] = []
        for point in line {
            along.append((along.last ?? 0) + (along.isEmpty ? 0 : RoutePolyline.distanceM(line[along.count - 1], point)))
        }
        let length = along.last ?? 0
        let isProfile = profileDistanceM.count == profileElevationM.count && profileDistanceM.count > 1
            && (profileDistanceM + profileElevationM).allSatisfy(\.isFinite)
            && zip(profileDistanceM, profileDistanceM.dropFirst()).allSatisfy { $0 <= $1 }
        guard length > 0, isProfile, let end = profileDistanceM.last, end > 0 else {
            self.init(distanceM: along, positions: line, elevationM: line.map { _ in nil })
            return
        }
        let samples = profileDistanceM.map { $0 / end * length }
        // A profile sample at a point of the line adds nothing.
        let merged = (along + samples).sorted().reduce(into: [Double]()) { kept, next in
            if let last = kept.last, next - last < 0.01 { return }
            kept.append(next)
        }
        self.init(
            distanceM: merged,
            positions: Self.interpolate(at: merged, along: along, values: line) { from, to, share in
                GeoPoint(lat: from.lat + (to.lat - from.lat) * share, lon: from.lon + (to.lon - from.lon) * share)
            },
            elevationM: Self.interpolate(at: merged, along: samples, values: profileElevationM) { $0 + ($1 - $0) * $2 }
        )
    }

    private init(
        elapsedSec: [Double] = [], distanceM: [Double], positions: [GeoPoint?], powerW: [Double?]? = nil, heartRateBpm: [Double?]? = nil,
        speedMps: [Double?]? = nil, elevationM: [Double?]
    ) {
        let none = [Double?](repeating: nil, count: distanceM.count)
        self.elapsedSec = elapsedSec
        self.distanceM = distanceM
        self.positions = positions
        self.powerW = powerW ?? none
        self.heartRateBpm = heartRateBpm ?? none
        self.speedMps = speedMps ?? none
        self.elevationM = elevationM
        gradePct = Self.grades(distanceM: distanceM, elevationM: elevationM)
        lineIndices = positions.indices.filter { positions[$0] != nil }
        line = positions.compactMap { $0 }
    }

    // MARK: Search

    /// The index of the sample nearest to `meters` from the start, or `nil` for an empty track.
    public func index(nearestDistance meters: Double) -> Int? { Self.nearest(meters, in: distanceM) }

    /// The index of the sample nearest to `seconds` from the start, or `nil` for a track without times.
    public func index(nearestElapsed seconds: Double) -> Int? { Self.nearest(seconds, in: elapsedSec) }

    /// The index of the sample nearest to `point` along the drawn line, or `nil` when the line is more than `limitM` away.
    ///
    /// The nearest part of the line counts first, because two samples can be far apart. The nearer end of that part is the result.
    /// The search uses a flat projection around `point`, which is exact enough for the length of a finger on a map.
    public func index(nearest point: GeoPoint, within limitM: Double) -> Int? {
        let metersPerDegree = 6_371_000.0 * .pi / 180
        let shrink = cos(point.lat * .pi / 180)
        let places = line.map { (x: ($0.lon - point.lon) * metersPerDegree * shrink, y: ($0.lat - point.lat) * metersPerDegree) }
        guard let first = places.first else { return nil }
        var best = (position: 0, squared: first.x * first.x + first.y * first.y)
        for position in places.indices.dropFirst() {
            let (from, to) = (places[position - 1], places[position])
            let (x, y) = (to.x - from.x, to.y - from.y)
            let length = x * x + y * y
            let share = length > 0 ? min(1, max(0, -(from.x * x + from.y * y) / length)) : 0
            let (east, north) = (from.x + share * x, from.y + share * y)
            let squared = east * east + north * north
            if squared < best.squared { best = (share > 0.5 ? position : position - 1, squared) }
        }
        return best.squared <= limitM * limitM ? lineIndices[best.position] : nil
    }

    /// The axis along which a step moves the selected point.
    public enum Axis: Hashable, Sendable {
        case distance
        case time
    }

    /// The sample a twentieth of the track after `index`, or before it, or `nil` for an empty track.
    ///
    /// The result is always another sample, until the end or the start of the track. Without a length on `axis`, the step uses
    /// the other axis. Without an `index`, the step starts at the first sample.
    public func index(stepFrom index: Int?, forward: Bool, along axis: Axis) -> Int? {
        guard count > 0 else { return nil }
        let from = min(count - 1, max(0, index ?? 0))
        let next = forward ? min(count - 1, from + 1) : max(0, from - 1)
        let axes = axis == .distance ? [distanceM, elapsedSec] : [elapsedSec, distanceM]
        guard let values = axes.first(where: { ($0.last ?? 0) > ($0.first ?? 0) }), let first = values.first, let last = values.last,
              let target = Self.nearest(values[from] + (forward ? 1 : -1) * (last - first) / 20, in: values)
        else { return next }
        return forward ? max(next, target) : min(next, target)
    }

    private static func nearest(_ value: Double, in values: [Double]) -> Int? {
        guard !values.isEmpty, value.isFinite else { return nil }
        let after = firstIndex(in: values, notBelow: value)
        guard after < values.count else { return values.count - 1 }
        guard after > 0 else { return 0 }
        return value - values[after - 1] <= values[after] - value ? after - 1 : after
    }

    /// The first index whose value is `value` or more, in ascending `values`, or the count when each value is less.
    private static func firstIndex(in values: [Double], notBelow value: Double) -> Int {
        var (low, high) = (0, values.count)
        while low < high {
            let middle = (low + high) / 2
            if values[middle] < value { low = middle + 1 } else { high = middle }
        }
        return low
    }

    // MARK: Values

    /// The mean of `values` over ``meanWindowSec`` around each sample, or `nil` where the sample has no value.
    public func mean(_ values: [Double?]) -> [Double?] {
        guard elapsedSec.count == values.count else { return values }
        let half = Self.meanWindowSec / 2
        var (start, end, sum, held) = (0, 0, 0.0, 0)
        return values.indices.map { index in
            while end < values.count, elapsedSec[end] < elapsedSec[index] + half {
                if let value = values[end] { (sum, held) = (sum + value, held + 1) }
                end += 1
            }
            while start < end, elapsedSec[start] < elapsedSec[index] - half {
                if let value = values[start] { (sum, held) = (sum - value, held - 1) }
                start += 1
            }
            return values[index] == nil || held == 0 ? nil : sum / Double(held)
        }
    }

    /// The means of `values` in `buckets` equal parts of the distance, for a small chart. A part without a value is `nil`.
    public func buckets(_ values: [Double?], count buckets: Int) -> [Double?] {
        guard lengthM > 0, buckets > 0, values.count == count else { return [] }
        var sums = Array(repeating: (sum: 0.0, held: 0), count: buckets)
        for (distance, value) in zip(distanceM, values) {
            guard let value else { continue }
            let bucket = min(buckets - 1, max(0, Int(distance / lengthM * Double(buckets))))
            sums[bucket] = (sums[bucket].sum + value, sums[bucket].held + 1)
        }
        return sums.map { $0.held > 0 ? $0.sum / Double($0.held) : nil }
    }

    /// The mean power and heart rate in one part of a run, for a chart over the time.
    public struct TimePoint: Hashable, Sendable {
        public let elapsedSec: Double
        public let powerW: Double?
        public let heartRateBpm: Double?
    }

    /// The run in about `parts` parts with the same number of samples. Each part stands at its first second.
    ///
    /// The last point stands at the last second with the values of the last part, so a line through the points covers the whole run.
    public func timePoints(parts: Int) -> [TimePoint] {
        guard let last = elapsedSec.last, elapsedSec.count == count, parts > 0 else { return [] }
        let size = max(1, count / parts)
        var points = stride(from: 0, to: count, by: size).map { start in
            func mean(_ values: [Double?]) -> Double? {
                let known = values[start..<min(count, start + size)].compactMap { $0 }
                return known.isEmpty ? nil : known.reduce(0, +) / Double(known.count)
            }
            return TimePoint(elapsedSec: elapsedSec[start], powerW: mean(powerW), heartRateBpm: mean(heartRateBpm))
        }
        if let end = points.last, end.elapsedSec < last {
            points.append(TimePoint(elapsedSec: last, powerW: end.powerW, heartRateBpm: end.heartRateBpm))
        }
        return points
    }

    private static func distances(_ measured: [Double?], positions: [GeoPoint?], speeds: [Double?], elapsedSec: [Double]) -> [Double] {
        var covered = 0.0
        if measured.contains(where: { $0 != nil }) {
            return measured.map { value in
                covered = max(covered, value ?? covered)
                return covered
            }
        }
        if positions.contains(where: { $0 != nil }) {
            var last: GeoPoint?
            return positions.map { position in
                guard let position else { return covered }
                covered += last.map { RoutePolyline.distanceM($0, position) } ?? 0
                last = position
                return covered
            }
        }
        return elapsedSec.indices.map { index in
            if index > 0 { covered += max(0, speeds[index] ?? 0) * max(0, elapsedSec[index] - elapsedSec[index - 1]) }
            return covered
        }
    }

    private static func grades(distanceM: [Double], elevationM: [Double?]) -> [Double?] {
        let known = zip(distanceM, elevationM).compactMap { distance, elevation in elevation.map { (distance: distance, elevation: $0) } }
        guard let first = known.first, let last = known.last, last.distance - first.distance >= gradeWindowM / 2 else {
            return elevationM.map { _ in nil }
        }
        let along = known.map(\.distance)
        let ends = distanceM.map { max(first.distance, $0 - gradeWindowM / 2) } + distanceM.map { min(last.distance, $0 + gradeWindowM / 2) }
        // Both halves ascend, so each half is one pass.
        let heights = [ends.prefix(distanceM.count), ends.suffix(distanceM.count)].map { half in
            interpolate(at: Array(half), along: along, values: known.map(\.elevation)) { $0 + ($1 - $0) * $2 }
        }
        return distanceM.indices.map { index in
            let run = ends[index + distanceM.count] - ends[index]
            guard elevationM[index] != nil, run >= gradeWindowM / 2 - 0.001 else { return nil }
            return (heights[1][index] - heights[0][index]) / run * 100
        }
    }

    /// The values at `places`, on straight lines between the values at `along`. Both ascend.
    private static func interpolate<Value>(
        at places: [Double], along: [Double], values: [Value], mix: (Value, Value, Double) -> Value
    ) -> [Value] {
        var segment = 0
        return places.map { place in
            while segment < along.count - 2, along[segment + 1] < place { segment += 1 }
            guard segment + 1 < along.count else { return values[segment] }
            let span = along[segment + 1] - along[segment]
            let share = span > 0 ? min(1, max(0, (place - along[segment]) / span)) : 0
            return mix(values[segment], values[segment + 1], share)
        }
    }
}
