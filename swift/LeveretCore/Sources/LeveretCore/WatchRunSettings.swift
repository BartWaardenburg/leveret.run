import Foundation

/// The length of the rolling average that the watch shows as live power.
public enum PowerSmoothingWindow: Int, Codable, CaseIterable, Hashable, Sendable {
    case threeSeconds = 3
    case tenSeconds = 10
    case thirtySeconds = 30

    /// The length of the window in seconds.
    public var seconds: Int { rawValue }
}

/// The runs on which the watch pauses the run by itself when the runner stands still.
public enum AutoPauseMode: String, Codable, CaseIterable, Hashable, Sendable {
    case off
    /// Only easy runs without structure. A structured workout or a race keeps counting.
    case easyRuns
    case always

    /// Returns `true` when auto-pause works for a run of `family` with `stepCount` steps.
    ///
    /// A run with more than one step is a structured workout. With ``easyRuns`` it keeps counting,
    /// so a standing recovery does not stop the clock of a time step. A free run and a race have
    /// no family, so only ``always`` pauses them.
    public func applies(to family: RecordingFamily?, stepCount: Int) -> Bool {
        switch self {
        case .off: return false
        case .easyRuns: return family == .easy && stepCount <= 1
        case .always: return true
        }
    }
}

/// The source of the distance for the full run. The watch keeps the source from the start to the end.
public enum DistanceSourceLock: String, Codable, CaseIterable, Hashable, Sendable {
    /// The calibrated speed of the pod. Without a pod at the start, the watch uses its own distance.
    case pod
    /// The distance of the watch from GPS and the motion sensors.
    case watch
}

/// The calibration factor of the pod. The watch multiplies the pod speed with the factor.
public enum PodCalibration {
    /// The lowest factor that the runner can set.
    public static let minimum = 0.9
    /// The highest factor that the runner can set.
    public static let maximum = 1.1
    /// The factor of a pod that the runner did not calibrate.
    public static let neutral = 1.0

    /// Returns `value` in the range ``minimum`` to ``maximum``, rounded to 3 decimals.
    ///
    /// A value that is not finite gives ``neutral``.
    public static func clamp(_ value: Double) -> Double {
        guard value.isFinite else { return neutral }
        let bounded = min(max(value, minimum), maximum)
        return (bounded * 1000).rounded() / 1000
    }
}

/// The run settings that the runner changes on the watch.
public struct WatchRunSettings: Codable, Hashable, Sendable {
    public var powerSmoothing: PowerSmoothingWindow
    /// The pod calibration factor. The setter keeps the value in the range of ``PodCalibration``.
    public var podCalibration: Double {
        didSet { podCalibration = PodCalibration.clamp(podCalibration) }
    }
    public var distanceSource: DistanceSourceLock
    public var autoPause: AutoPauseMode
    /// `true` when the watch turns on Water Lock at the start of a run.
    public var waterLockAtStart: Bool

    /// The settings of a new watch.
    public static let standard = WatchRunSettings(
        powerSmoothing: .threeSeconds,
        podCalibration: PodCalibration.neutral,
        distanceSource: .pod,
        autoPause: .easyRuns,
        waterLockAtStart: true
    )

    public init(
        powerSmoothing: PowerSmoothingWindow,
        podCalibration: Double,
        distanceSource: DistanceSourceLock,
        autoPause: AutoPauseMode,
        waterLockAtStart: Bool
    ) {
        self.powerSmoothing = powerSmoothing
        self.podCalibration = PodCalibration.clamp(podCalibration)
        self.distanceSource = distanceSource
        self.autoPause = autoPause
        self.waterLockAtStart = waterLockAtStart
    }

    private enum CodingKeys: String, CodingKey {
        case powerSmoothing, podCalibration, distanceSource, autoPause, waterLockAtStart
    }

    /// Decodes stored settings. A missing or unknown value takes the value of ``standard``.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let standard = Self.standard
        powerSmoothing = (try? container.decode(PowerSmoothingWindow.self, forKey: .powerSmoothing))
            ?? standard.powerSmoothing
        podCalibration = PodCalibration.clamp(
            (try? container.decode(Double.self, forKey: .podCalibration)) ?? standard.podCalibration
        )
        distanceSource = (try? container.decode(DistanceSourceLock.self, forKey: .distanceSource))
            ?? standard.distanceSource
        autoPause = (try? container.decode(AutoPauseMode.self, forKey: .autoPause)) ?? standard.autoPause
        waterLockAtStart = (try? container.decode(Bool.self, forKey: .waterLockAtStart)) ?? standard.waterLockAtStart
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(powerSmoothing, forKey: .powerSmoothing)
        try container.encode(podCalibration, forKey: .podCalibration)
        try container.encode(distanceSource, forKey: .distanceSource)
        try container.encode(autoPause, forKey: .autoPause)
        try container.encode(waterLockAtStart, forKey: .waterLockAtStart)
    }
}
