import Foundation

extension RecordingPowerSource {
    /// The name on the screens.
    public var title: String { self == .pod ? "Pod" : "Watch" }
}

/// The device that measured the power of a run. `unknown` for a run whose file does not tell it.
public enum RunPowerSource: String, Codable, CaseIterable, Hashable, Sendable {
    case pod, watch, unknown

    /// A source that this build does not know counts as unknown, so a new value never hides a run.
    public init(from decoder: any Decoder) throws {
        self = RunPowerSource(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }

    public var title: String {
        switch self {
        case .pod: "Pod"
        case .watch: "Watch"
        case .unknown: "Unknown"
        }
    }

    /// The name of this source, or `nil` when it is the same as `reference`. An unknown reference is `nil`.
    public func title(unless reference: RecordingPowerSource?) -> String? { measured == reference ? nil : title }

    /// The device, or `nil` for an unknown source.
    public var measured: RecordingPowerSource? { RecordingPowerSource(rawValue: rawValue) }

    /// `true` when the power of a run with this source is on the scale of the `active` source.
    ///
    /// The pod and the watch do not give the same watts for the same run. A run with an unknown source counts, so a
    /// runner keeps the runs of an import. The rule matches `isOnActiveScale` in `packages/models/src/PowerSource.ts`.
    public func isOnScale(of active: RecordingPowerSource?) -> Bool {
        measured == nil || active == nil || measured == active
    }
}

/// The value that a load comes from.
public enum RunLoadBasis: String, Codable, Hashable, Sendable {
    case criticalPower = "critical-power"
    case stryd
    /// The critical power of the other power source, so the load is an estimate.
    case otherSource = "other-source"
    case averagePower = "average-power"
    case duration
    /// A basis that this build does not know.
    case other

    public init(from decoder: any Decoder) throws {
        self = RunLoadBasis(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
}

/// A load that is measured or an estimate. A sum with an estimate is an estimate.
public struct LoadValue: Codable, Hashable, Sendable, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral {
    public let value: Double
    public let isEstimate: Bool

    public init(_ value: Double, isEstimate: Bool = false) {
        self.value = value
        self.isEstimate = isEstimate
    }

    public init(integerLiteral value: Int) { self.init(Double(value)) }
    public init(floatLiteral value: Double) { self.init(value) }

    public static func + (left: LoadValue, right: LoadValue) -> LoadValue {
        LoadValue(left.value + right.value, isEstimate: left.isEstimate || right.isEstimate)
    }

    /// The whole load, such as `52`, with `~` before an estimate.
    public var text: String { marked(RunFormat.fixed(value, digits: 0)) }

    /// The load for VoiceOver, such as `estimated 52`.
    public var spoken: String { Self.spoken(text) }

    /// `text` with `~` before it when this load is an estimate, for a value that follows from this load.
    public func marked(_ text: String) -> String { isEstimate ? "~" + text : text }

    /// `text` for VoiceOver: `estimated 52` for `~52`.
    public static func spoken(_ text: String) -> String { text.hasPrefix("~") ? "estimated " + text.dropFirst() : text }

    /// The load of each day of `series`. A day with an estimated run has an estimate.
    public static func byDay(_ series: [(date: String, load: Double)], estimatedDays: Set<String>) -> [String: LoadValue] {
        Dictionary(
            series.map { ($0.date, LoadValue($0.load, isEstimate: estimatedDays.contains($0.date))) }, uniquingKeysWith: { first, _ in first }
        )
    }
}

/// The steps that a run on the watch uses, after the check of the scale of its power targets.
public struct PowerTargetCheck: Hashable, Sendable {
    /// The steps of the plan. A power target on the wrong scale is gone, and the step keeps its name, its kind and its end.
    public let steps: [PreparedStep]
    /// The reason that the power targets are gone, or `nil` when the steps keep their targets.
    public let reason: Reason?

    /// The reason that a run has no power targets.
    public enum Reason: Hashable, Sendable {
        /// The targets are on the scale of this source, and the run records the other one.
        case scale(RecordingPowerSource)
        /// The runner has no critical power, so the server could not make the targets.
        case noCriticalPower
    }

    /// Checks the power targets of `steps` for a run that records the power of `recording`.
    ///
    /// The server makes the power targets from the critical power in use, which belongs to `criticalPowerSource`.
    /// The pod and the watch do not give the same watts, so a target on the scale of the other source is wrong.
    /// An unknown source changes nothing. `serverDroppedTargets` is `true` for a run that the server sent without
    /// its targets, because the runner has no critical power.
    public init(
        steps: [PreparedStep], recording: RecordingPowerSource, criticalPowerSource: RecordingPowerSource?,
        serverDroppedTargets: Bool = false
    ) {
        guard let criticalPowerSource, criticalPowerSource != recording, steps.contains(where: \.hasPowerTarget) else {
            self.steps = steps
            reason = serverDroppedTargets ? .noCriticalPower : nil
            return
        }
        self.steps = steps.map { step in
            step.hasPowerTarget ? PreparedStep(name: step.name, kind: step.kind, end: step.end, target: .none) : step
        }
        reason = .scale(criticalPowerSource)
    }

    /// The line on the pre-run screen, such as `Power targets off: pod CP`, or `nil` when the steps keep their targets.
    public var warning: String? {
        switch reason {
        case .scale(.pod): return "Power targets off: pod CP"
        case .scale(.watch): return "Power targets off: watch CP"
        case .noCriticalPower: return "Power targets off: no CP"
        case nil: return nil
        }
    }
}

extension PreparedStep {
    var hasPowerTarget: Bool {
        if case .power = target { true } else { false }
    }
}
