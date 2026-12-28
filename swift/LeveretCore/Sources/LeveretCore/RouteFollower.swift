import Foundation

/// The decoder of the encoded polyline format with five decimals, the format of `packages/models/src/Route.ts`.
public enum EncodedPolyline {
    /// The points of `text`, or `nil` when the text is not a whole polyline with positions on the earth.
    public static func decode(_ text: String) -> [GeoPoint]? {
        var points: [GeoPoint] = []
        var values: (lat: Int64, lon: Int64) = (0, 0)
        var bytes = text.utf8.makeIterator()
        while let first = bytes.next() {
            guard let lat = readValue(first, &bytes), let next = bytes.next(), let lon = readValue(next, &bytes) else { return nil }
            values = (values.lat + lat, values.lon + lon)
            let point = GeoPoint(lat: Double(values.lat) / 100_000, lon: Double(values.lon) / 100_000)
            guard isOnEarth(point) else { return nil }
            points.append(point)
        }
        return points
    }

    static func isOnEarth(_ point: GeoPoint) -> Bool {
        (-90...90).contains(point.lat) && (-180...180).contains(point.lon)
    }

    private static func readValue(_ first: UInt8, _ bytes: inout String.UTF8View.Iterator) -> Int64? {
        var byte = first
        var result: Int64 = 0
        var shift: Int64 = 0
        while true {
            guard (63...126).contains(byte), shift <= 30 else { return nil }
            let digit = Int64(byte - 63)
            result |= (digit & 0x1F) << shift
            shift += 5
            if digit < 0x20 { return result & 1 == 1 ? ~(result >> 1) : result >> 1 }
            guard let next = bytes.next() else { return nil }
            byte = next
        }
    }
}

/// A position in meters on the flat plane of one route: `x` is east and `y` is north.
public struct RoutePoint: Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }

    func distance(to other: RoutePoint) -> Double {
        let dx = other.x - x, dy = other.y - y
        return (dx * dx + dy * dy).squareRoot()
    }
}

/// The line of a route on a flat plane, with the distance of each point from the start.
public struct RouteLine: Hashable, Sendable {
    /// The largest number of points. The server sends at most 1 500.
    private static let maximumPoints = 5000

    public private(set) var points: [RoutePoint]
    /// The distance of each point from the start in meters.
    public private(set) var along: [Double]
    private let centre: GeoPoint
    private let metersPerDegree: RoutePoint
    /// The share of the route distance and the length of the simplified line.
    private let scale: Double

    /// The length of the route in meters.
    public var lengthM: Double { along.last ?? 0 }

    /// Creates a line of an encoded polyline. `distanceM` is the length of the route before the server simplified it.
    public init?(encoded: String, distanceM: Double?) {
        guard let points = EncodedPolyline.decode(encoded) else { return nil }
        self.init(points: points, distanceM: distanceM)
    }

    /// Creates a line, or returns `nil` without two different points or with a point that is not on the earth.
    public init?(points source: [GeoPoint], distanceM: Double? = nil) {
        guard let first = source.first, source.count <= Self.maximumPoints, source.allSatisfy(EncodedPolyline.isOnEarth) else { return nil }
        let lats = source.map(\.lat)
        let middle = ((lats.min() ?? first.lat) + (lats.max() ?? first.lat)) / 2
        let degree = 6_371_000 * Double.pi / 180
        let centre = GeoPoint(lat: middle, lon: first.lon)
        let metersPerDegree = RoutePoint(x: degree * cos(middle * .pi / 180), y: degree)
        var points: [RoutePoint] = []
        for point in source {
            let next = Self.project(point, centre: centre, metersPerDegree: metersPerDegree)
            if let last = points.last, last.distance(to: next) < 0.01 { continue }
            points.append(next)
        }
        guard points.count > 1 else { return nil }
        let length = zip(points, points.dropFirst()).reduce(0) { $0 + $1.0.distance(to: $1.1) }
        let ratio = (distanceM ?? length) / length
        self.centre = centre
        self.metersPerDegree = metersPerDegree
        self.points = points
        scale = (0.9...1.15).contains(ratio) ? ratio : 1
        along = Self.measure(points, scale: scale)
    }

    public func project(_ point: GeoPoint) -> RoutePoint {
        Self.project(point, centre: centre, metersPerDegree: metersPerDegree)
    }

    /// The point at `distance` meters from the start. A distance outside the route gives its end.
    public func point(at distance: Double) -> RoutePoint {
        guard distance > 0 else { return points[0] }
        guard distance < lengthM else { return points[points.count - 1] }
        let segment = self.segment(at: distance)
        let share = (distance - along[segment]) / (along[segment + 1] - along[segment])
        let a = points[segment], b = points[segment + 1]
        return RoutePoint(x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share)
    }

    /// The index of the segment that holds `distance`.
    public func segment(at distance: Double) -> Int {
        var low = 0, high = points.count - 2
        while low < high {
            let middle = (low + high + 1) / 2
            if along[middle] <= distance { low = middle } else { high = middle - 1 }
        }
        return low
    }

    /// `true` when the finish is within 50 m of the start.
    var isClosed: Bool { lengthM > 200 && points[0].distance(to: points[points.count - 1]) <= 50 }

    /// The same closed line with its start and finish at `distance`.
    func starting(at distance: Double) -> RouteLine {
        let start = point(at: distance)
        let segment = self.segment(at: distance)
        var turned: [RoutePoint] = []
        for next in [start] + points[(segment + 1)...] + points[...segment] + [start] {
            if let last = turned.last, last.distance(to: next) < 0.01 { continue }
            turned.append(next)
        }
        var copy = self
        copy.points = turned
        copy.along = Self.measure(turned, scale: scale)
        return copy
    }

    private static func measure(_ points: [RoutePoint], scale: Double) -> [Double] {
        var total = 0.0
        var along = [0.0]
        along.reserveCapacity(points.count)
        for (a, b) in zip(points, points.dropFirst()) {
            total += a.distance(to: b) * scale
            along.append(total)
        }
        return along
    }

    private static func project(_ point: GeoPoint, centre: GeoPoint, metersPerDegree: RoutePoint) -> RoutePoint {
        let lon = (point.lon - centre.lon).remainder(dividingBy: 360)
        return RoutePoint(x: lon * metersPerDegree.x, y: (point.lat - centre.lat) * metersPerDegree.y)
    }
}

/// One GPS fix for the ``RouteFollower``.
public struct RouteFix: Hashable, Sendable {
    /// The time of the fix in seconds. All times of one follower use the same clock.
    public let time: Double
    public let point: GeoPoint
    /// The accuracy of a position whose real accuracy is not known. It never counts as off the route.
    public static let unknownAccuracyM = 50.0

    /// The horizontal accuracy in meters.
    public let accuracyM: Double
    /// The direction of the run in degrees clockwise from north, or `nil` without a reliable value.
    public let courseDegrees: Double?

    public init(time: Double, lat: Double, lon: Double, accuracyM: Double, courseDegrees: Double?) {
        self.time = time
        point = GeoPoint(lat: lat, lon: lon)
        self.accuracyM = accuracyM
        self.courseDegrees = courseDegrees
    }
}

/// What the route page shows at one moment.
public struct RouteGuidance: Hashable, Sendable {
    public enum Status: Hashable, Sendable {
        /// No fix placed the runner on the route yet.
        case waiting
        case onRoute
        case offRoute
        case finished
    }

    public var status: Status = .waiting
    /// `false` after 10 seconds without a fix. The place then stays at the last fix.
    public var hasSignal = true
    /// The place on the route, in meters from the start.
    public var alongM: Double = 0
    public var distanceLeftM: Double
    /// The done share of the route, from 0 to 1.
    public var progress: Double = 0
    public var position: RoutePoint?
    /// The last reliable direction of the run, or `nil` before the first one.
    public var courseDegrees: Double?
    /// The distance to the route in meters.
    public var offRouteM: Double = 0
    /// The nearest point of the route while the runner is off the route.
    public var nearest: RoutePoint?
    /// The path of the runner since the last place on the route.
    public var stray: [RoutePoint] = []
}

/// Follows the runner along a route: the place on the line, the distance left and the off-route state.
///
/// The follower is pure and takes at most one fix per second. It searches near the last place first, so the
/// place stays on the right leg of an out-and-back, a loop or a crossing. It searches the full line when the
/// runner is off the route, takes a shortcut, or turns before the end of an out-and-back.
/// The recorder does not read the follower.
public struct RouteFollower: Sendable {
    /// The distance to the route above which a sample counts as off the route.
    public static let offLimitM = 30.0
    /// The number of samples in a row above ``offLimitM`` that starts the off-route state.
    public static let offSamples = 10
    /// The distance to the route below which a sample counts as back on the route.
    public static let onLimitM = 25.0
    /// The number of samples in a row below ``onLimitM`` that ends the off-route state.
    public static let onSamples = 3
    /// The shortest time from the haptic of an alert to the next alert, in seconds.
    public static let alertInterval = 60.0
    /// The largest accuracy in meters of a fix that can end the route, or open it again after the finish.
    public static let finishAccuracyM = 20.0
    /// The number of samples near the finish that ends the route.
    public static let finishSamples = 3
    /// The number of samples in a row before the finish that opens the route again.
    public static let reopenSamples = 5
    /// The time without a fix after which the signal is lost, in seconds.
    public static let signalTimeout = 10.0

    /// The number of segments ahead of the last place in the near search.
    private static let windowSegments = 40
    /// The cost of a segment against the direction of the runner, in meters.
    private static let opposedCost = 20.0
    /// The fastest move that is not a GPS jump, in meters per second.
    private static let maximumSpeed = 12.0
    private static let strayLimit = 300

    /// The line that ``guidance`` uses. A closed route that starts in the middle gets its start there.
    public private(set) var line: RouteLine
    public private(set) var guidance: RouteGuidance

    private var isPlaced = false
    private var lastFix: (time: Double, point: RoutePoint)?
    /// The time of the last fix of any quality, or of the first update without one.
    private var signalTime: Double?
    private var jump: (time: Double, point: RoutePoint, count: Int)?
    /// The start of the last move of 10 m, for the direction without a GPS course.
    private var moveStart: RoutePoint?
    private var moveHeading: Double?
    private var offCount = 0
    private var onCount = 0
    private var awayCount = 0
    private var opposedCount = 0
    private var finishCount = 0
    private var reopenCount = 0
    /// `true` after a pause, until a fix places the runner again.
    private var searchesFullLine = false
    private var lastAlert: Double?
    /// `true` from the moment that the runner left the route until ``alertPlayed(at:)`` or the return.
    private var isAlertDue = false

    private struct Match {
        let along: Double
        let point: RoutePoint
        let distance: Double
        let cost: Double
        let isOpposed: Bool
    }

    public init(line: RouteLine) {
        self.line = line
        guidance = RouteGuidance(distanceLeftM: line.lengthM)
    }

    /// Takes the fix of one sample, or `nil` without a fresh fix. A repeated, older or broken fix changes nothing.
    ///
    /// Returns `true` when the runner left the route and an alert is due. It stays `true` until the caller plays
    /// the haptic and calls ``alertPlayed(at:)``, or until the runner is back on the route.
    public mutating func update(fix: RouteFix?, now: Double) -> Bool {
        follow(fix, now: now)
        return isAlertDue
    }

    /// Starts the ``alertInterval`` at the moment that the haptic of an alert plays.
    public mutating func alertPlayed(at now: Double) {
        lastAlert = now
        isAlertDue = false
    }

    /// Takes the positions of the run before this moment, on moving time and without an alert.
    ///
    /// A position without an accuracy gets ``RouteFix/unknownAccuracyM``, so an old journal never gives an
    /// off-route state that the runner did not have.
    public mutating func replay(_ positions: some Sequence<RunPosition>) {
        for position in positions {
            let fix = RouteFix(
                time: position.elapsedSec, lat: position.point.lat, lon: position.point.lon,
                accuracyM: position.accuracyM ?? RouteFix.unknownAccuracyM, courseDegrees: nil
            )
            follow(fix, now: position.elapsedSec)
        }
        lastAlert = nil
        isAlertDue = false
    }

    private mutating func follow(_ fix: RouteFix?, now: Double) {
        guard let fix, fix.time.isFinite, fix.accuracyM.isFinite, fix.accuracyM >= 0, EncodedPolyline.isOnEarth(fix.point) else {
            checkSignal(now: now)
            return
        }
        if let lastFix, fix.time <= lastFix.time, lastFix.time - fix.time < 60 {
            checkSignal(now: now)
            return
        }
        signalTime = now
        guidance.hasSignal = true
        let point = line.project(fix.point)
        guard !isJump(to: point, fix: fix) else { return }
        jump = nil
        let moved = lastFix.map { $0.point.distance(to: point) } ?? 0
        lastFix = (fix.time, point)
        guidance.position = point
        if let course = fix.courseDegrees, course.isFinite { guidance.courseDegrees = course }
        let heading = heading(at: point, course: fix.courseDegrees)
        if guidance.status == .finished {
            checkFinish(point, accuracy: fix.accuracyM, heading: heading)
            return
        }
        place(point, moved: moved, accuracy: fix.accuracyM, heading: heading, now: now)
    }

    /// Continues after a pause. The runner can be at another place, so each count starts again and the next
    /// good fix searches the full line.
    public mutating func resume() {
        offCount = 0
        onCount = 0
        awayCount = 0
        opposedCount = 0
        reopenCount = 0
        searchesFullLine = isPlaced
        jump = nil
        signalTime = nil
        moveStart = nil
        moveHeading = nil
    }

    private mutating func checkSignal(now: Double) {
        guard let signalTime else {
            signalTime = now
            return
        }
        if now - signalTime >= Self.signalTimeout { guidance.hasSignal = false }
    }

    /// `true` for a move that a runner cannot make. Three fixes in a row near the new place confirm it.
    private mutating func isJump(to point: RoutePoint, fix: RouteFix) -> Bool {
        func isPossible(from start: RoutePoint, since time: Double) -> Bool {
            start.distance(to: point) <= max(30, abs(fix.time - time) * Self.maximumSpeed) + min(fix.accuracyM, 50)
        }
        guard let lastFix, !isPossible(from: lastFix.point, since: lastFix.time) else { return false }
        var count = 1
        if let jump, isPossible(from: jump.point, since: jump.time) { count = jump.count + 1 }
        jump = (fix.time, point, count)
        return count < 3
    }

    /// The GPS course, or the direction of the last move of 10 m.
    private mutating func heading(at point: RoutePoint, course: Double?) -> Double? {
        guard let start = moveStart else {
            moveStart = point
            return course
        }
        if start.distance(to: point) >= 10 {
            moveHeading = atan2(point.x - start.x, point.y - start.y) * 180 / .pi
            moveStart = point
        }
        return course ?? moveHeading
    }

    private mutating func place(_ point: RoutePoint, moved: Double, accuracy: Double, heading: Double?, now: Double) {
        guard isPlaced else {
            findFirstPlace(point, accuracy: accuracy, heading: heading)
            return
        }
        if guidance.status == .offRoute {
            returnToRoute(point, accuracy: accuracy, heading: heading)
            return
        }
        if searchesFullLine, accuracy <= Self.offLimitM, let match = placeAfterPause(point, heading: heading) {
            clearCounts()
            commit(match, accuracy: accuracy)
            return
        }

        let reach = min(max(50, moved * 1.5 + accuracy * 2), 500)
        let window = (guidance.alongM - 40)...(guidance.alongM + reach)
        let expected = guidance.alongM + moved
        let near = search(point, heading: heading, window: window) { abs($0 - expected) * 0.2 }
        if let near, near.distance <= Self.offLimitM {
            awayCount = 0
            offCount = 0
            opposedCount = near.isOpposed ? opposedCount + 1 : 0
            if opposedCount >= 10 {
                opposedCount = 0
                if let turned = relocation(point, heading: heading, limit: Self.offLimitM), !turned.isOpposed {
                    commit(turned, accuracy: accuracy)
                    return
                }
            }
            commit(near, accuracy: accuracy)
            return
        }
        // The limit is the off-route limit, so each distance either gives a new place or counts as off the route.
        awayCount += 1
        if awayCount >= 5, let other = relocation(point, heading: heading, limit: Self.offLimitM) {
            clearCounts()
            commit(other, accuracy: accuracy)
            return
        }
        guard let nearest = search(point, heading: nil, cost: { _ in 0 }) else { return }
        countAway(nearest, point: point, accuracy: accuracy)
        guard guidance.status == .offRoute, lastAlert.map({ now - $0 >= Self.alertInterval }) ?? true else { return }
        isAlertDue = true
    }

    private mutating func clearCounts() {
        offCount = 0
        onCount = 0
        awayCount = 0
        opposedCount = 0
    }

    /// The start of the route. A runner who was off the route first must come back with the samples of a return.
    private mutating func findFirstPlace(_ point: RoutePoint, accuracy: Double, heading: Double?) {
        let match = search(point, heading: heading) { min($0 * 0.01, 15) }
        let isBack: Bool
        if guidance.status == .offRoute {
            onCount = (match?.distance ?? .infinity) < Self.onLimitM ? onCount + 1 : 0
            isBack = onCount >= Self.onSamples
        } else {
            isBack = (match?.distance ?? .infinity) <= Self.offLimitM
        }
        if isBack, let match {
            begin(at: match, accuracy: accuracy)
        } else if let nearest = search(point, heading: nil, cost: { _ in 0 }) {
            countAway(nearest, point: point, accuracy: accuracy)
        }
    }

    /// The place on the full line after a pause. A place far from the last one must be clearly nearer to the runner,
    /// so the runner stays on the same leg of an out-and-back.
    private func placeAfterPause(_ point: RoutePoint, heading: Double?) -> Match? {
        let last = guidance.alongM
        return search(point, heading: heading, limit: Self.offLimitM) { abs($0 - last) <= 100 ? 0 : 15 }
    }

    /// Opens the route again when good fixes show the runner on the way to the finish.
    ///
    /// A runner who goes back along the last part is against the line, so a cool-down does not open the route.
    private mutating func checkFinish(_ point: RoutePoint, accuracy: Double, heading: Double?) {
        let length = line.lengthM
        let window = max(length - 500, length * 0.75)...length
        guard accuracy <= Self.finishAccuracyM, heading != nil,
              let match = search(point, heading: heading, window: window, limit: Self.onLimitM, cost: { _ in 0 }),
              !match.isOpposed, length - match.along > 40
        else {
            reopenCount = 0
            return
        }
        reopenCount += 1
        guard reopenCount >= Self.reopenSamples else { return }
        clearCounts()
        commit(match, accuracy: accuracy)
    }

    /// Counts a sample away from the last place. A fix with a poor accuracy does not count.
    private mutating func countAway(_ nearest: Match, point: RoutePoint, accuracy: Double) {
        appendStray(point)
        if nearest.distance <= Self.offLimitM {
            offCount = 0
        } else if accuracy <= Self.offLimitM {
            offCount += 1
        }
        if offCount >= Self.offSamples, guidance.status != .offRoute {
            guidance.status = .offRoute
            onCount = 0
        }
        guard guidance.status == .offRoute else { return }
        guidance.offRouteM = nearest.distance
        guidance.nearest = nearest.point
    }

    private mutating func returnToRoute(_ point: RoutePoint, accuracy: Double, heading: Double?) {
        guard let nearest = search(point, heading: nil, cost: { _ in 0 }) else { return }
        guidance.offRouteM = nearest.distance
        guidance.nearest = nearest.point
        appendStray(point)
        onCount = nearest.distance < Self.onLimitM ? onCount + 1 : 0
        if onCount >= Self.onSamples, let match = relocation(point, heading: heading, limit: Self.onLimitM) {
            clearCounts()
            commit(match, accuracy: accuracy)
        }
    }

    /// The best place on the full line within `limit` of the runner, with a preference for a place near the last one.
    private func relocation(_ point: RoutePoint, heading: Double?, limit: Double) -> Match? {
        let last = guidance.alongM
        return search(point, heading: heading, limit: limit) { min(abs($0 - last) * 0.005, 15) }
    }

    /// Takes the first place on the route. A runner who starts a loop in the middle gets the full loop.
    private mutating func begin(at match: Match, accuracy: Double) {
        isPlaced = true
        clearCounts()
        if line.isClosed, match.along > 50, !passesTwice(match) {
            line = line.starting(at: match.along)
            let start = Match(along: 0, point: match.point, distance: match.distance, cost: 0, isOpposed: false)
            commit(start, accuracy: accuracy)
        } else {
            commit(match, accuracy: accuracy)
        }
    }

    /// `true` when another part of the line is also at the place of `match`, as on an out-and-back.
    private func passesTwice(_ match: Match) -> Bool {
        let length = line.lengthM
        return search(match.point, heading: nil, limit: Self.offLimitM, cost: { along in
            let gap = abs(along - match.along)
            return min(gap, length - gap) < 100 ? .infinity : 0
        }) != nil
    }

    private mutating func commit(_ match: Match, accuracy: Double) {
        isAlertDue = false
        searchesFullLine = false
        reopenCount = 0
        guidance.status = .onRoute
        guidance.offRouteM = match.distance
        guidance.nearest = nil
        guidance.stray = []
        guidance.alongM = match.along
        guidance.distanceLeftM = max(line.lengthM - match.along, 0)
        guidance.progress = min(max(match.along / line.lengthM, 0), 1)
        guard guidance.distanceLeftM < 30, guidance.progress >= 0.9 else {
            finishCount = 0
            return
        }
        // One bad fix can lie near the finish. Only a good fix counts.
        if accuracy <= Self.finishAccuracyM { finishCount += 1 }
        guard finishCount >= Self.finishSamples else { return }
        finishCount = 0
        guidance.status = .finished
        guidance.distanceLeftM = 0
        guidance.progress = 1
    }

    private mutating func appendStray(_ point: RoutePoint) {
        if guidance.stray.isEmpty, isPlaced { guidance.stray = [line.point(at: guidance.alongM)] }
        if let last = guidance.stray.last, last.distance(to: point) < 5 { return }
        guidance.stray.append(point)
        if guidance.stray.count > Self.strayLimit {
            guidance.stray = guidance.stray.enumerated().filter { $0.offset % 2 == 0 }.map(\.element)
        }
    }

    /// The segment point with the lowest sum of its distance, the cost of its place and the cost of its direction.
    ///
    /// The search covers the full line, or the part in `window` with at most ``windowSegments`` segments ahead.
    private func search(
        _ point: RoutePoint, heading: Double?, window: ClosedRange<Double>? = nil, limit: Double = .infinity,
        cost: (Double) -> Double
    ) -> Match? {
        var best: Match?
        var bestCost = Double.infinity
        let first = window.map { line.segment(at: max($0.lowerBound, 0)) } ?? 0
        let last = window == nil
            ? line.points.count - 2
            : min(line.segment(at: guidance.alongM) + Self.windowSegments, line.points.count - 2)
        let direction = heading.map { (x: sin($0 * .pi / 180), y: cos($0 * .pi / 180)) }
        for index in first...last {
            let start = line.along[index], length = line.along[index + 1] - start
            if let window, start > window.upperBound { break }
            let a = line.points[index], b = line.points[index + 1]
            let dx = b.x - a.x, dy = b.y - a.y
            let square = dx * dx + dy * dy
            var share = min(max(((point.x - a.x) * dx + (point.y - a.y) * dy) / square, 0), 1)
            if let window {
                share = min(max(share, (window.lowerBound - start) / length), (window.upperBound - start) / length)
                share = min(max(share, 0), 1)
            }
            let place = RoutePoint(x: a.x + dx * share, y: a.y + dy * share)
            let distance = place.distance(to: point)
            guard distance <= limit, distance < bestCost else { continue }
            let along = start + length * share
            // The cosine of 100 degrees: a runner across the line is not against it.
            let isOpposed = direction.map { ($0.x * dx + $0.y * dy) / square.squareRoot() < -0.17 } ?? false
            let total = distance + cost(along) + (isOpposed ? Self.opposedCost : 0)
            guard total < bestCost else { continue }
            bestCost = total
            best = Match(along: along, point: place, distance: distance, cost: total, isOpposed: isOpposed)
        }
        return best
    }
}

/// A circular map window in the flat plane of a route, in meters.
public struct RouteMapWindow: Hashable, Sendable {
    public let center: RoutePoint
    public let radiusM: Double

    public init(center: RoutePoint, radiusM: Double) {
        self.center = center
        self.radiusM = radiusM
    }

    /// The axis-aligned bounding box that encloses this circle.
    public var bounds: RouteBounds {
        RouteBounds(
            minX: center.x - radiusM,
            minY: center.y - radiusM,
            maxX: center.x + radiusM,
            maxY: center.y + radiusM
        )
    }
}

/// The map from the plane of a route to the points of a screen, where `y` goes down.
public struct RouteMapTransform: Hashable, Sendable {
    /// Precomputed trigonometric transform for fast per-point projection within one frame.
    public struct Affine: Hashable, Sendable {
        private let centerX: Double
        private let centerY: Double
        private let anchorX: Double
        private let anchorY: Double
        private let cosScale: Double
        private let sinScale: Double

        public init(_ transform: RouteMapTransform) {
            let angle = transform.headingDegrees * .pi / 180
            let invScale = 1.0 / transform.metersPerPoint
            centerX = transform.center.x
            centerY = transform.center.y
            anchorX = transform.anchor.x
            anchorY = transform.anchor.y
            cosScale = cos(angle) * invScale
            sinScale = sin(angle) * invScale
        }

        public func apply(_ point: RoutePoint) -> RoutePoint {
            let dx = point.x - centerX
            let dy = point.y - centerY
            return RoutePoint(
                x: anchorX + dx * cosScale - dy * sinScale,
                y: anchorY - dx * sinScale - dy * cosScale
            )
        }
    }

    /// The place of the route that sits at ``anchor``.
    public let center: RoutePoint
    /// The direction that points up on the screen, in degrees clockwise from north.
    public let headingDegrees: Double
    public let metersPerPoint: Double
    public let anchor: RoutePoint

    public init(center: RoutePoint, headingDegrees: Double, metersPerPoint: Double, anchor: RoutePoint) {
        self.center = center
        self.headingDegrees = headingDegrees
        self.metersPerPoint = metersPerPoint
        self.anchor = anchor
    }

    /// The map with north up that shows the full `line` in a rectangle of the screen.
    public static func fitting(_ line: RouteLine, minX: Double, minY: Double, width: Double, height: Double) -> RouteMapTransform {
        let xs = line.points.map(\.x), ys = line.points.map(\.y)
        let west = xs.min() ?? 0, east = xs.max() ?? 0, south = ys.min() ?? 0, north = ys.max() ?? 0
        return RouteMapTransform(
            center: RoutePoint(x: (west + east) / 2, y: (south + north) / 2),
            headingDegrees: 0,
            metersPerPoint: max((east - west) / max(width, 1), (north - south) / max(height, 1), 0.01),
            anchor: RoutePoint(x: minX + width / 2, y: minY + height / 2)
        )
    }

    /// A precomputed affine projection with sine and cosine evaluated once.
    public var affine: Affine { Affine(self) }

    public func apply(_ point: RoutePoint) -> RoutePoint {
        affine.apply(point)
    }

    /// The circle around the screen center that encloses `[0, width] x [0, height]` at any heading.
    public func window(width: Double, height: Double) -> RouteMapWindow {
        let angle = headingDegrees * .pi / 180
        let ux = (width / 2 - anchor.x) * metersPerPoint
        let uy = (height / 2 - anchor.y) * metersPerPoint
        let dx = ux * cos(angle) - uy * sin(angle)
        let dy = -ux * sin(angle) - uy * cos(angle)
        let radiusM = (width * width + height * height).squareRoot() * 0.5 * metersPerPoint
        return RouteMapWindow(center: RoutePoint(x: center.x + dx, y: center.y + dy), radiusM: radiusM)
    }
}
