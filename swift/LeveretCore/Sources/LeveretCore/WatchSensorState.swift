import Foundation

/// The power source that the runner prefers on the watch.
///
/// A run locks one source at its start and keeps it to the end (ADR 0005), so the power of one run
/// never mixes the pod and the watch.
public enum PowerSourcePreference: String, Codable, CaseIterable, Hashable, Sendable {
    /// The pod when it is connected at the start, otherwise the watch.
    case auto
    /// The pod. The pre-run screen waits for the pod. A start without the pod records watch power.
    case pod
    /// The watch, also when a pod is connected.
    case watch

    /// Returns the source that the run keeps from the start to the end.
    public func resolveForRun(podConnected: Bool) -> RecordingPowerSource {
        switch self {
        case .auto, .pod: return podConnected ? .pod : .watch
        case .watch: return .watch
        }
    }

    /// `true` when the pre-run screen waits for the pod before the instant start.
    public var waitsForPod: Bool { self == .pod }

    /// The name on the settings screens.
    public var label: String {
        switch self {
        case .auto: return "Auto"
        case .pod: return "Pod"
        case .watch: return "Watch"
        }
    }

    /// The value of the sensors row in the settings: `Watch`, `No pod`, `Pod 86%` or `Pod`.
    public func sensorsValue(pairedPod: PairedPod?) -> String {
        if self == .watch { return "Watch" }
        guard let pairedPod else { return "No pod" }
        guard let battery = pairedPod.batteryPercent else { return "Pod" }
        return "Pod \(battery)%"
    }
}

/// The state of one sensor check on the pre-run screen.
public enum SensorCheck: Hashable, Sendable {
    case searching
    case locked
    case unavailable
}

/// The power check on the pre-run screen: the sensor that the check names and its state.
///
/// The Paper boards are A2-01 and A2-02. The watch is ready at once, so its check is always locked. A pod that the
/// runner expects keeps the check until it connects, so a missing pod never shows as ready.
public struct PowerSensorCheck: Hashable, Sendable {
    public let source: RecordingPowerSource
    public let state: SensorCheck

    public init(source: RecordingPowerSource, state: SensorCheck) {
        self.source = source
        self.state = state
    }

    /// Creates the check for the preference of the runner and the state of the pod.
    ///
    /// With the preference `auto` and no paired pod, a search that finds nothing is no fault: the watch measures the power.
    public init(preference: PowerSourcePreference, hasPairedPod: Bool, pod: SensorCheck) {
        let expectsPod = preference == .pod || (preference == .auto && (hasPairedPod || pod != .searching))
        source = expectsPod ? .pod : .watch
        state = expectsPod ? pod : .locked
    }
}

extension RecordingPowerSource {
    /// The locked source and the power window on the pre-run screen, such as `Power: Pod, 10 s`.
    public func lockLine(smoothing: PowerSmoothingWindow) -> String {
        let name = self == .pod ? "Pod" : "Watch"
        return "Power: \(name), \(smoothing.seconds) s"
    }
}

/// Returns a battery level in percent from 0 to 100, or `nil` for a value that is not a level.
func batteryPercent(_ value: Int?) -> Int? {
    guard let value, (0...100).contains(value) else { return nil }
    return value
}

/// A pod that the watch found during a scan.
public struct DiscoveredPod: Hashable, Sendable, Identifiable {
    /// The Bluetooth identifier of the pod.
    public let id: String
    public let name: String
    /// The signal strength in dBm, or `nil` when the scan did not give one.
    public let signal: Int?

    public init(id: String, name: String, signal: Int?) {
        self.id = id
        self.name = name
        self.signal = signal
    }

    /// Returns `pods` with the strongest signal first. A pod without a signal goes last. Equal signals keep the name order.
    public static func sorted(_ pods: [DiscoveredPod]) -> [DiscoveredPod] {
        pods.sorted { left, right in
            switch (left.signal, right.signal) {
            case let (leftSignal?, rightSignal?) where leftSignal != rightSignal: return leftSignal > rightSignal
            case (.some, nil): return true
            case (nil, .some): return false
            default: return left.name < right.name
            }
        }
    }
}

/// The pod that the runner paired on the watch, kept in the settings of the watch.
public struct PairedPod: Codable, Hashable, Sendable {
    /// The Bluetooth identifier of the pod.
    public let identifier: String
    public let name: String
    /// The battery level in percent at the last read, or `nil` when the pod did not give one.
    public let batteryPercent: Int?

    /// Creates a paired pod. A battery level out of 0 to 100 becomes `nil`.
    public init(identifier: String, name: String, batteryPercent: Int?) {
        self.identifier = identifier
        self.name = name
        self.batteryPercent = LeveretCore.batteryPercent(batteryPercent)
    }

    private enum CodingKeys: String, CodingKey {
        case identifier, name, batteryPercent
    }

    /// Decodes a stored pod. A battery level out of 0 to 100 becomes `nil`.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        identifier = try container.decode(String.self, forKey: .identifier)
        name = try container.decode(String.self, forKey: .name)
        batteryPercent = LeveretCore.batteryPercent(try? container.decode(Int.self, forKey: .batteryPercent))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(identifier, forKey: .identifier)
        try container.encode(name, forKey: .name)
        try container.encodeIfPresent(batteryPercent, forKey: .batteryPercent)
    }
}

/// The state of the pod on the pairing screen of the watch.
public enum PodConnectionState: Hashable, Sendable {
    /// The watch has no paired pod and does not scan.
    case none
    /// The watch scans and has found no pod yet.
    case scanning
    /// The watch scans and found these pods, strongest signal first.
    case found([DiscoveredPod])
    /// The watch is paired with a pod. `batteryPercent` is `nil` when the pod did not give a level.
    case connected(name: String, batteryPercent: Int?)

    /// The state as one short line, such as `Connected, 86%` or `Connected, Battery --`.
    public var statusText: String {
        switch self {
        case .none: return "No pod"
        case .scanning: return "Scanning"
        case let .found(pods): return pods.count == 1 ? "Found 1 pod" : "Found \(pods.count) pods"
        case let .connected(_, battery):
            guard let battery = LeveretCore.batteryPercent(battery) else { return "Connected, Battery --" }
            return "Connected, \(battery)%"
        }
    }

    /// The state without the battery, such as `Connected` or `Found 2 pods`, for a screen that shows the battery apart.
    public var title: String {
        if case .connected = self { return "Connected" }
        return statusText
    }

    /// The battery of a connected pod, such as `86%` or `Battery --`, or `nil` without a connected pod.
    public var batteryText: String? {
        guard case let .connected(_, battery) = self else { return nil }
        return LeveretCore.batteryPercent(battery).map { "\($0)%" } ?? "Battery --"
    }
}
