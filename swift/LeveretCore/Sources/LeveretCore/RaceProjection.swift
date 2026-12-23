import Foundation

/// The goal of a race: the course length, the goal time, the power cap and the fuel marks.
public struct RaceGoal: Codable, Hashable, Sendable {
    /// The length of a half marathon in meters.
    public static let halfMarathonMeters = 21_097.5

    public let distanceM: Double
    /// The goal finish time in seconds, or `nil` for a race without a goal.
    public let goalSec: Double?
    /// The highest power that the runner plans to hold, or `nil` without a cap.
    public let powerCapW: Double?
    /// The course distances where the runner takes fuel, in meters.
    public let fuelMarksM: [Double]

    public init(distanceM: Double, goalSec: Double?, powerCapW: Double?, fuelMarksM: [Double]) {
        self.distanceM = distanceM
        self.goalSec = goalSec
        self.powerCapW = powerCapW
        self.fuelMarksM = fuelMarksM.filter { $0 > 0 && $0 < distanceM }.sorted()
    }

    /// A half marathon with fuel at 7 km and 14 km.
    public static func halfMarathon(goalSec: Double?, powerCapW: Double?) -> RaceGoal {
        RaceGoal(distanceM: halfMarathonMeters, goalSec: goalSec, powerCapW: powerCapW, fuelMarksM: [7000, 14_000])
    }

    /// The goal pace in seconds per kilometer, or `nil` without a goal.
    public var goalPaceSecPerKm: Double? {
        guard let goalSec, distanceM > 0 else { return nil }
        return goalSec / distanceM * 1000
    }

    /// The end of each of `count` equal course segments, in meters. The last end is the finish.
    public func segmentEnds(count: Int) -> [Double] {
        guard count > 0 else { return [] }
        return (1...count).map { distanceM * Double($0) / Double(count) }
    }
}

/// The state of a race at one moment: the finish time at the present pace, and the gap to the goal.
public struct RaceProjection: Hashable, Sendable {
    /// The runner against the goal, as the screen shows the numbers.
    public enum Standing: Hashable, Sendable {
        case ahead
        case onGoal
        case behind
    }

    /// The projection needs this distance before it trusts the pace of the runner. The start of a race is
    /// too irregular, and each second at the start is minutes at the finish.
    public static let minimumMeters = 500.0

    /// The course distance, at most the race distance.
    public let distanceM: Double
    /// The course distance to the finish.
    public let remainingM: Double
    /// The finish time at the average pace up to now, in whole seconds, or `nil` before ``minimumMeters``.
    public let etaSec: Double?
    /// The whole seconds behind the goal schedule at this distance. A negative value means ahead.
    /// `nil` before ``minimumMeters`` and without a goal.
    public let deltaSec: Double?
    /// The runner against the goal, or `nil` when ``deltaSec`` is `nil`. When the finish time equals the goal, or the
    /// gap is less than half a second, the runner is on the goal.
    public let standing: Standing?
    /// The share of the course that is done, from 0 to 1.
    public let progress: Double

    /// Projects the race at `elapsedSec` of moving time and `distanceM` of course distance.
    public static func project(goal: RaceGoal, elapsedSec: Double, distanceM: Double) -> RaceProjection {
        let total = max(goal.distanceM, 1)
        let distance = min(max(distanceM.isFinite ? distanceM : 0, 0), total)
        let elapsed = max(elapsedSec.isFinite ? elapsedSec : 0, 0)
        let remaining = total - distance
        let eta = distance >= minimumMeters ? (elapsed + remaining * (elapsed / distance)).rounded() : nil
        let delta = eta == nil ? nil : goal.goalSec.map { (elapsed - $0 * (distance / total)).rounded() }
        return RaceProjection(
            distanceM: distance,
            remainingM: remaining,
            etaSec: eta,
            deltaSec: delta,
            standing: delta.map { gap in
                if gap == 0 || eta == goal.goalSec?.rounded() { return .onGoal }
                return gap < 0 ? .ahead : .behind
            },
            progress: distance / total
        )
    }
}

/// Snaps the course distance to a kilometer marker when the runner presses the button at the marker.
///
/// The watch keeps the measured distance in the recording. The race screen shows the measured
/// distance plus an offset, and a snap sets that offset so the course distance equals the marker.
public enum CourseMarkerSnap {
    /// The distance between two course markers in meters.
    public static let markerSpacingM = 1000.0
    /// The press snaps only when the course distance is this near to a marker, in meters.
    public static let toleranceM = 150.0

    /// Returns the new offset when `measuredM + offsetM` is within ``toleranceM`` of a marker after the start.
    /// Returns `nil` when no marker is near. Then the offset stays.
    public static func snap(
        measuredM: Double,
        offsetM: Double,
        markerSpacingM: Double = markerSpacingM,
        toleranceM: Double = toleranceM
    ) -> Double? {
        guard measuredM.isFinite, offsetM.isFinite, markerSpacingM > 0 else { return nil }
        let course = measuredM + offsetM
        let marker = (course / markerSpacingM).rounded() * markerSpacingM
        guard marker > 0, abs(course - marker) <= toleranceM else { return nil }
        return marker - measuredM
    }
}
