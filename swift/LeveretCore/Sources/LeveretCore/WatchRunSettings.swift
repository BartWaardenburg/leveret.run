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

/// The run settings that the runner changes on the watch.
public struct WatchRunSettings: Codable, Hashable, Sendable {
    /// The rolling window of the power that the watch shows during a run.
    public var powerSmoothing: PowerSmoothingWindow
    /// The source of the power that the runner prefers. A run locks one source at its start.
    public var powerSource: PowerSourcePreference
    /// The pod calibration factor. The setter keeps the value in the range of ``CalibrationFactor``.
    public var podCalibration: Double {
        didSet { podCalibration = CalibrationFactor.clamp(podCalibration) }
    }
    public var distanceSource: DistanceSourceLock
    public var autoPause: AutoPauseMode
    /// `true` when the watch turns on Water Lock at the start of a run.
    public var waterLockAtStart: Bool
    /// `true` when the watch plays a haptic for a value outside the target. See ``TargetAlerts``.
    public var targetAlerts: Bool

    /// The settings of a new watch.
    public static let standard = WatchRunSettings(
        powerSmoothing: .tenSeconds,
        powerSource: .auto,
        podCalibration: CalibrationFactor.neutral,
        distanceSource: .pod,
        autoPause: .easyRuns,
        waterLockAtStart: false
    )

    public init(
        powerSmoothing: PowerSmoothingWindow,
        powerSource: PowerSourcePreference = .auto,
        podCalibration: Double,
        distanceSource: DistanceSourceLock,
        autoPause: AutoPauseMode,
        waterLockAtStart: Bool,
        targetAlerts: Bool = true
    ) {
        self.powerSmoothing = powerSmoothing
        self.powerSource = powerSource
        self.podCalibration = CalibrationFactor.clamp(podCalibration)
        self.distanceSource = distanceSource
        self.autoPause = autoPause
        self.waterLockAtStart = waterLockAtStart
        self.targetAlerts = targetAlerts
    }

    private enum CodingKeys: String, CodingKey {
        case powerSmoothing, powerSource, podCalibration, distanceSource, autoPause, waterLockAtStart, targetAlerts
    }

    /// Decodes stored settings. A missing or unknown value takes the value of ``standard``.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let standard = Self.standard
        powerSmoothing = (try? container.decode(PowerSmoothingWindow.self, forKey: .powerSmoothing))
            ?? standard.powerSmoothing
        powerSource = (try? container.decode(PowerSourcePreference.self, forKey: .powerSource)) ?? standard.powerSource
        podCalibration = CalibrationFactor.clamp(
            (try? container.decode(Double.self, forKey: .podCalibration)) ?? standard.podCalibration
        )
        distanceSource = (try? container.decode(DistanceSourceLock.self, forKey: .distanceSource))
            ?? standard.distanceSource
        autoPause = (try? container.decode(AutoPauseMode.self, forKey: .autoPause)) ?? standard.autoPause
        waterLockAtStart = (try? container.decode(Bool.self, forKey: .waterLockAtStart)) ?? standard.waterLockAtStart
        targetAlerts = (try? container.decode(Bool.self, forKey: .targetAlerts)) ?? standard.targetAlerts
    }

    /// The calibration factor of the pod.
    public var calibration: CalibrationFactor { CalibrationFactor(podCalibration) }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(powerSmoothing, forKey: .powerSmoothing)
        try container.encode(powerSource, forKey: .powerSource)
        try container.encode(podCalibration, forKey: .podCalibration)
        try container.encode(distanceSource, forKey: .distanceSource)
        try container.encode(autoPause, forKey: .autoPause)
        try container.encode(waterLockAtStart, forKey: .waterLockAtStart)
        try container.encode(targetAlerts, forKey: .targetAlerts)
    }
}
