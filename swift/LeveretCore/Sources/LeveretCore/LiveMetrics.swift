import Foundation

/// The rolling average of the power readings over a ``PowerSmoothingWindow``.
///
/// The average works on whole seconds of moving time. A second without a reading does not count,
/// so a short drop of the pod does not pull the average to zero. A window without a reading gives `nil`.
public struct RollingPowerAverage: Hashable, Sendable {
    public let window: PowerSmoothingWindow
    private var readings: [Reading] = []

    private struct Reading: Hashable, Sendable {
        let second: Int
        let watts: Double
    }

    public init(window: PowerSmoothingWindow) {
        self.window = window
    }

    /// Adds the reading of `second` and returns the average of the window that ends at `second`.
    ///
    /// The average ignores a reading that is not finite or negative, and a second that is not later than the last second.
    @discardableResult
    public mutating func add(second: Int, watts: Double?) -> Double? {
        if let last = readings.last, second <= last.second { return average(at: last.second) }
        if let watts, watts.isFinite, watts >= 0 {
            readings.append(Reading(second: second, watts: watts))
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
        return inWindow.reduce(0) { $0 + $1.watts } / Double(inWindow.count)
    }
}

/// Adds up the distance from the calibrated speed of the pod.
///
/// Each sample adds the speed times the seconds since the last sample. A step of more than
/// ``maximumStep`` seconds adds nothing, so a long drop of the pod never adds a guessed distance.
public struct PodDistanceIntegrator: Hashable, Sendable {
    /// The longest step between two samples that adds distance, in seconds.
    public static let maximumStep = 3.0

    /// The calibration factor. See ``PodCalibration``.
    public let calibration: Double
    /// The distance up to the last sample, in meters.
    public private(set) var meters: Double = 0
    private var lastElapsedSec: Double?

    public init(calibration: Double) {
        self.calibration = PodCalibration.clamp(calibration)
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

/// One closed kilometer of a run.
public struct KilometerSplit: Hashable, Sendable {
    /// The number of the kilometer, from 1.
    public let kilometer: Int
    /// The moving seconds of the kilometer.
    public let durationSec: Double
    /// The average power of the samples in the kilometer, or `nil` without a reading.
    public let averagePowerW: Double?

    public init(kilometer: Int, durationSec: Double, averagePowerW: Double?) {
        self.kilometer = kilometer
        self.durationSec = durationSec
        self.averagePowerW = averagePowerW
    }
}

/// Closes a ``KilometerSplit`` each time the distance passes a whole kilometer.
///
/// The splitter puts the time of the crossing on a straight line between the two samples around it.
/// The pace of a split is its duration, in seconds per kilometer.
public struct KilometerSplitter: Hashable, Sendable {
    /// The length of one split in meters.
    public static let splitMeters = 1000.0
    /// The open split needs this distance before it gives a lap pace.
    public static let minimumLapMeters = 50.0

    public private(set) var splits: [KilometerSplit] = []
    /// The number of whole kilometers before the first sample of this splitter.
    private let kilometersBefore: Int
    private var splitStartSec: Double
    private var splitStartDistanceM: Double
    private var lastElapsedSec: Double?
    private var lastDistanceM: Double
    private var powerSum: Double = 0
    private var powerCount = 0

    /// Creates a splitter for a run that starts at `elapsedSec` and `distanceM`.
    ///
    /// A run that continues after an interruption starts at its last sample. The open split then
    /// starts at that sample, and the numbers of the next splits continue from that distance.
    public init(elapsedSec: Double = 0, distanceM: Double = 0) {
        let distance = distanceM.isFinite ? max(distanceM, 0) : 0
        kilometersBefore = Int((distance / Self.splitMeters).rounded(.down))
        splitStartSec = elapsedSec.isFinite ? elapsedSec : 0
        splitStartDistanceM = distance
        lastDistanceM = distance
    }

    /// The last closed split, or `nil` before the first kilometer.
    public var lastSplit: KilometerSplit? { splits.last }

    /// Adds one sample of moving time and distance.
    public mutating func record(elapsedSec: Double, distanceM: Double, powerW: Double?) {
        guard elapsedSec.isFinite, distanceM.isFinite else { return }
        if let lastElapsedSec, elapsedSec <= lastElapsedSec { return }
        let previousElapsed = lastElapsedSec ?? elapsedSec
        let previousDistance = lastDistanceM
        let distance = max(distanceM, previousDistance)
        if let powerW, powerW.isFinite {
            powerSum += powerW
            powerCount += 1
        }
        var nextMark = Double(kilometersBefore + splits.count + 1) * Self.splitMeters
        while distance >= nextMark {
            let share = distance > previousDistance ? (nextMark - previousDistance) / (distance - previousDistance) : 1
            let crossing = previousElapsed + (elapsedSec - previousElapsed) * min(max(share, 0), 1)
            splits.append(KilometerSplit(
                kilometer: kilometersBefore + splits.count + 1,
                durationSec: crossing - splitStartSec,
                averagePowerW: powerCount > 0 ? powerSum / Double(powerCount) : nil
            ))
            splitStartSec = crossing
            splitStartDistanceM = nextMark
            powerSum = 0
            powerCount = 0
            nextMark = Double(kilometersBefore + splits.count + 1) * Self.splitMeters
        }
        lastElapsedSec = elapsedSec
        lastDistanceM = distance
    }

    /// The pace of the open split in seconds per kilometer, or `nil` before ``minimumLapMeters``.
    public var lapPaceSecPerKm: Double? {
        guard let lastElapsedSec else { return nil }
        let meters = lastDistanceM - splitStartDistanceM
        guard meters >= Self.minimumLapMeters else { return nil }
        return (lastElapsedSec - splitStartSec) / meters * 1000
    }
}
