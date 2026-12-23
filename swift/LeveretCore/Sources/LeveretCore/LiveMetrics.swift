import Foundation

/// The rolling average of the readings of one sensor over a ``PowerSmoothingWindow``, for example the power.
///
/// The average works on whole seconds of moving time. A second without a reading does not count,
/// so a short drop of the pod does not pull the average to zero. A window without a reading gives `nil`.
public struct RollingAverage: Hashable, Sendable {
    public let window: PowerSmoothingWindow
    private var readings: [Reading] = []

    private struct Reading: Hashable, Sendable {
        let second: Int
        let value: Double
    }

    public init(window: PowerSmoothingWindow) {
        self.window = window
    }

    /// Adds the reading of `second` and returns the average of the window that ends at `second`.
    ///
    /// The average ignores a reading that is not finite or negative, and a second that is not later than the last second.
    @discardableResult
    public mutating func add(second: Int, value: Double?) -> Double? {
        if let last = readings.last, second <= last.second { return average(at: last.second) }
        if let value, value.isFinite, value >= 0 {
            readings.append(Reading(second: second, value: value))
        }
        let oldest = second - window.seconds + 1
        readings.removeAll { $0.second < oldest }
        return average(at: second)
    }

    /// The average of the readings from `second - window + 1` up to `second`, or `nil` without a reading.
    public func average(at second: Int) -> Double? {
        let oldest = second - window.seconds + 1
        let inWindow = readings.filter { $0.second >= oldest && $0.second <= second }
        guard !inWindow.isEmpty else { return nil }
        return inWindow.reduce(0) { $0 + $1.value } / Double(inWindow.count)
    }
}

/// Adds up the distance from the calibrated speed of the pod.
///
/// Each sample adds the speed times the seconds since the last sample. A step of more than
/// ``maximumStep`` seconds adds nothing, so a long drop of the pod never adds a guessed distance.
public struct PodDistanceIntegrator: Hashable, Sendable {
    /// The longest step between two samples that adds distance, in seconds.
    public static let maximumStep = 3.0

    /// The calibration factor. See ``CalibrationFactor``.
    public let calibration: Double
    /// The distance up to the last sample, in meters.
    public private(set) var meters: Double = 0
    private var lastElapsedSec: Double?

    public init(calibration: Double) {
        self.calibration = CalibrationFactor.clamp(calibration)
    }

    /// Adds the sample at `elapsedSec` of moving time with the pod speed `speedMps`, and returns the distance.
    @discardableResult
    public mutating func add(elapsedSec: Double, speedMps: Double?) -> Double {
        guard elapsedSec.isFinite else { return meters }
        defer { lastElapsedSec = max(lastElapsedSec ?? elapsedSec, elapsedSec) }
        guard let last = lastElapsedSec,
              let speedMps, speedMps.isFinite, speedMps >= 0
        else { return meters }
        let step = elapsedSec - last
        guard step > 0, step <= Self.maximumStep else { return meters }
        meters += speedMps * calibration * step
        return meters
    }
}

/// A change of the auto-pause state.
public enum AutoPauseChange: Hashable, Sendable {
    case paused
    case resumed
}

/// Pauses a run when the runner stands still, and resumes it when the runner runs again.
///
/// The detector works on wall-clock seconds, because moving time stops during a pause. A run pauses
/// after ``stopSeconds`` of speed under ``stopSpeedMps``, and resumes after ``resumeSeconds`` of speed
/// at or over ``resumeSpeedMps``. A sample without a speed reading keeps the state and the counters.
public struct AutoPauseDetector: Hashable, Sendable {
    public let stopSpeedMps: Double
    public let resumeSpeedMps: Double
    public let stopSeconds: Double
    public let resumeSeconds: Double
    /// `true` while the detector holds the run paused.
    public private(set) var isPaused = false
    private var conditionSince: Double?

    public init(stopSpeedMps: Double = 0.9, resumeSpeedMps: Double = 1.6, stopSeconds: Double = 4, resumeSeconds: Double = 2) {
        self.stopSpeedMps = stopSpeedMps
        self.resumeSpeedMps = resumeSpeedMps
        self.stopSeconds = stopSeconds
        self.resumeSeconds = resumeSeconds
    }

    /// Adds the speed at `time` and returns the change that it causes, or `nil`.
    @discardableResult
    public mutating func update(speedMps: Double?, at time: Double) -> AutoPauseChange? {
        guard time.isFinite, let speedMps, speedMps.isFinite else { return nil }
        let meetsCondition = isPaused ? speedMps >= resumeSpeedMps : speedMps < stopSpeedMps
        guard meetsCondition else {
            conditionSince = nil
            return nil
        }
        let since = conditionSince ?? time
        conditionSince = since
        guard time - since >= (isPaused ? resumeSeconds : stopSeconds) else { return nil }
        isPaused.toggle()
        conditionSince = nil
        return isPaused ? .paused : .resumed
    }

    /// Clears the state, for example after the runner resumed by hand.
    public mutating func reset() {
        isPaused = false
        conditionSince = nil
    }
}

/// One closed split of a run: a kilometer, or a mile for a runner who uses miles.
public struct DistanceSplit: Hashable, Sendable {
    /// The number of the split, from 1.
    public let number: Int
    /// The moving seconds of the split.
    public let durationSec: Double
    /// The average power of the samples in the split, or `nil` without a reading.
    public let averagePowerW: Double?
    /// The average heart rate of the samples in the split, or `nil` without a reading.
    public let averageHeartRateBpm: Double?

    public init(number: Int, durationSec: Double, averagePowerW: Double?, averageHeartRateBpm: Double? = nil) {
        self.number = number
        self.durationSec = durationSec
        self.averagePowerW = averagePowerW
        self.averageHeartRateBpm = averageHeartRateBpm
    }
}

/// The split that the runner is in.
public struct OpenSplit: Hashable, Sendable {
    /// The number of the split, from 1.
    public let number: Int
    /// The moving seconds from the start of the split.
    public let durationSec: Double
    /// The meters from the start of the split.
    public let distanceM: Double
    public let averagePowerW: Double?
    public let averageHeartRateBpm: Double?

    /// The pace up to now in seconds per kilometer, or `nil` before ``DistanceSplitter/minimumLapMeters``.
    public var paceSecPerKm: Double? {
        guard distanceM >= DistanceSplitter.minimumLapMeters else { return nil }
        return durationSec / distanceM * 1000
    }
}

/// Closes a ``DistanceSplit`` each time the distance passes a whole kilometer, or a whole mile.
///
/// The splitter puts the time of the crossing on a straight line between the two samples around it.
/// The pace of a split is its duration, in seconds per unit. The splitter uses the time as the recording holds it, in
/// whole seconds with one sample per second, so the recording of the run gives the same splits.
public struct DistanceSplitter: Hashable, Sendable {
    /// The unit of one split.
    public let unit: DistanceUnitChoice
    /// The open split needs this distance before it gives a lap pace.
    public static let minimumLapMeters = 50.0
    /// The course distances with a time of their own on the splits page of a race, in meters.
    public static let checkpointsM = [5000.0, 10_000, 15_000]

    public private(set) var splits: [DistanceSplit] = []
    /// The moving seconds at which the runner passed each of ``checkpointsM``. A checkpoint ahead has no entry.
    public private(set) var checkpointSec: [Double: Double] = [:]
    private var splitStartSec: Double = 0
    private var splitStartDistanceM: Double = 0
    private var lastElapsedSec: Double?
    private var lastDistanceM: Double = 0
    private var open = Sums()
    /// The sums of the last closed split, for a marker that moves its end.
    private var closed = Sums()

    /// The readings of one split.
    private struct Sums: Hashable, Sendable {
        private var powerSum = 0.0
        private var powerCount = 0
        private var heartRateSum = 0.0
        private var heartRateCount = 0

        var averagePowerW: Double? { powerCount > 0 ? powerSum / Double(powerCount) : nil }
        var averageHeartRateBpm: Double? { heartRateCount > 0 ? heartRateSum / Double(heartRateCount) : nil }

        mutating func add(powerW: Double?, heartRateBpm: Double?) {
            if let powerW, powerW.isFinite {
                powerSum += powerW
                powerCount += 1
            }
            if let heartRateBpm, heartRateBpm.isFinite {
                heartRateSum += heartRateBpm
                heartRateCount += 1
            }
        }

        mutating func add(_ other: Sums) {
            powerSum += other.powerSum
            powerCount += other.powerCount
            heartRateSum += other.heartRateSum
            heartRateCount += other.heartRateCount
        }
    }

    /// Creates a splitter for a run from its start.
    ///
    /// A run that continues after an interruption replays its samples first, so each split has
    /// its full moving time. ``RunJournal/resume(_:unit:)`` does that replay.
    public init(unit: DistanceUnitChoice = .km) {
        self.unit = unit
    }

    /// The distance in meters at which the open split started.
    public var openSplitStartM: Double { splitStartDistanceM }

    /// The last closed split, or `nil` before the first one.
    public var lastSplit: DistanceSplit? { splits.last }

    /// The split that the runner is in, or `nil` before the first sample.
    public var openSplit: OpenSplit? {
        lastElapsedSec.map {
            OpenSplit(
                number: splits.count + 1, durationSec: $0 - splitStartSec, distanceM: lastDistanceM - splitStartDistanceM,
                averagePowerW: open.averagePowerW, averageHeartRateBpm: open.averageHeartRateBpm
            )
        }
    }

    /// Adds one sample of moving time and distance. A second sample in the same whole second does not count.
    public mutating func record(elapsedSec: Double, distanceM: Double, powerW: Double?, heartRateBpm: Double? = nil) {
        guard elapsedSec.isFinite, distanceM.isFinite else { return }
        let second = elapsedSec.rounded(.down)
        if let lastElapsedSec, second <= lastElapsedSec { return }
        open.add(powerW: powerW, heartRateBpm: heartRateBpm)
        advance(to: max(distanceM, lastDistanceM), at: second)
    }

    /// Moves the runner to a course marker, for a press `seconds` after the last sample.
    ///
    /// The press is the end of the split of that marker, also when the measured distance passed the whole kilometer or
    /// mile a short time before. The next split starts at the press.
    public mutating func snap(toDistanceM marker: Double, afterLastSampleSec seconds: Double) {
        guard let lastElapsedSec, marker.isFinite else { return }
        // The next sample is at most one second later, and it must come after the press.
        let press = lastElapsedSec + min(max(seconds.isFinite ? seconds : 0, 0), 0.99)
        let number = (marker / unit.meters).rounded()
        let isSplit = abs(marker - number * unit.meters) < 0.5
        if isSplit, let last = splits.last, Double(last.number) == number {
            closed.add(open)
            open = Sums()
            splits[splits.count - 1] = split(
                number: last.number, durationSec: last.durationSec + press - splitStartSec, sums: closed
            )
            splitStartSec = press
            lastDistanceM = splitStartDistanceM
            self.lastElapsedSec = press
        } else {
            // Half a meter of rounding must not leave the split open.
            advance(to: max(isSplit ? number * unit.meters : marker, splitStartDistanceM), at: press)
        }
        for checkpoint in Self.checkpointsM where checkpoint > lastDistanceM { checkpointSec[checkpoint] = nil }
        if checkpointSec[lastDistanceM] != nil { checkpointSec[lastDistanceM] = press }
    }

    /// Moves to `distance` at `elapsed`, and closes each split and each checkpoint on the way.
    private mutating func advance(to distance: Double, at elapsed: Double) {
        let previousElapsed = lastElapsedSec ?? elapsed
        let previousDistance = lastDistanceM
        func crossing(_ mark: Double) -> Double {
            let share = distance > previousDistance ? (mark - previousDistance) / (distance - previousDistance) : 1
            return previousElapsed + (elapsed - previousElapsed) * min(max(share, 0), 1)
        }
        for checkpoint in Self.checkpointsM where checkpoint > previousDistance && checkpoint <= distance {
            checkpointSec[checkpoint] = crossing(checkpoint)
        }
        var nextMark = Double(splits.count + 1) * unit.meters
        while distance >= nextMark {
            let end = crossing(nextMark)
            splits.append(split(number: splits.count + 1, durationSec: end - splitStartSec, sums: open))
            closed = open
            open = Sums()
            splitStartSec = end
            splitStartDistanceM = nextMark
            nextMark = Double(splits.count + 1) * unit.meters
        }
        lastElapsedSec = elapsed
        lastDistanceM = distance
    }

    private func split(number: Int, durationSec: Double, sums: Sums) -> DistanceSplit {
        DistanceSplit(
            number: number, durationSec: durationSec, averagePowerW: sums.averagePowerW, averageHeartRateBpm: sums.averageHeartRateBpm
        )
    }

    /// The pace of the open split in seconds per kilometer, or `nil` before ``minimumLapMeters``.
    public var lapPaceSecPerKm: Double? { openSplit?.paceSecPerKm }
}
