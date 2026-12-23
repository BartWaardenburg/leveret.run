import Foundation

/// The values of `GET /prepared-runs` that are not runs: the display settings, the critical power and the goal.
public struct WatchDocumentValues: Codable, Hashable, Sendable {
    /// The `changeSeq` of the display settings, or `nil` when an older server sent none.
    public var displaySeq: Int?
    public var distanceUnit: DistanceUnitChoice?
    /// The raw value of the API, `watts` or `percent_cp`.
    public var powerDisplay: String?
    public var cpWatts: Double?
    /// The power source of ``cpWatts``, or `nil` when it is not known.
    public var cpSource: RecordingPowerSource?
    /// The goal time of the goal race when it is a half marathon, or `nil` without such a goal.
    public var halfMarathonGoalSec: Double?

    public init(
        displaySeq: Int? = nil, distanceUnit: DistanceUnitChoice? = nil, powerDisplay: String? = nil,
        cpWatts: Double? = nil, cpSource: RecordingPowerSource? = nil, halfMarathonGoalSec: Double? = nil
    ) {
        self.displaySeq = displaySeq
        self.distanceUnit = distanceUnit
        self.powerDisplay = powerDisplay
        self.cpWatts = cpWatts
        self.cpSource = cpSource
        self.halfMarathonGoalSec = halfMarathonGoalSec
    }
}

/// How the watch shows distances, paces and powers. The recording and the targets stay in meters and watts.
public struct WatchDisplay: Hashable, Sendable {
    public let unit: DistanceUnitChoice
    /// The critical power behind a percentage, or `nil` when the watch shows watts.
    public let cpWatts: Double?

    /// Kilometers and watts, for a watch without account settings.
    public static let standard = WatchDisplay(unit: .km, cpWatts: nil)

    public init(unit: DistanceUnitChoice, cpWatts: Double?) {
        self.unit = unit
        self.cpWatts = cpWatts.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
    }

    /// Chooses the settings for a run that records the power of `source`.
    ///
    /// The settings reach the watch in the document of the server and in the context of the phone. The higher
    /// `changeSeq` wins. The pod and the watch do not give the same watts, so a run on the other source than the
    /// critical power shows watts. An unknown source counts as the same one.
    public init(document: WatchDocumentValues?, account: WatchAccountSettings?, recording source: RecordingPowerSource) {
        let usesAccount = (account?.changeSeq ?? .min) > (document?.displaySeq ?? .min)
        let powerDisplay = usesAccount ? account?.powerDisplay : document?.powerDisplay
        let cpWatts = document?.cpWatts ?? account?.cpWatts
        let isOnScale = document?.cpSource.map { $0 == source } ?? true
        self.init(
            unit: (usesAccount ? account?.distanceUnit : document?.distanceUnit) ?? .km,
            cpWatts: powerDisplay == "percent_cp" && isOnScale ? cpWatts : nil
        )
    }

    /// `watts` in the unit of the screen.
    public func power(_ watts: Double?) -> Double? {
        guard let watts, let cpWatts else { return watts }
        return watts / cpWatts * 100
    }

    /// The unit after a target, `W` or `% CP`.
    public var powerUnit: String { cpWatts == nil ? "W" : "% CP" }

    /// The unit after a number where the space is short, `W` or `%`.
    public var shortPowerUnit: String { cpWatts == nil ? "W" : "%" }
}

/// The texts of the watch screens. A missing value shows as `--`, and a missing pace as `--:--`.
extension WatchDisplay {
    public func powerText(_ watts: Double?) -> String { WatchNumber.text(power(watts)) }

    /// A distance without its unit, such as `12.40`.
    public func distanceText(_ meters: Double, decimals: Int = 2) -> String {
        String(format: "%.\(decimals)f", max(meters.isFinite ? meters : 0, 0) / unit.meters)
    }

    /// A pace in minutes and seconds per unit, such as `4:05`.
    public func paceText(_ secondsPerKilometer: Double?) -> String {
        guard let secondsPerKilometer, secondsPerKilometer > 0, secondsPerKilometer < 3600 else { return "--:--" }
        return RunFormat.pace(secondsPerKm: secondsPerKilometer, unit: unit)
    }

    /// The pace of a speed in meters per second. A speed of a walk that stops has no useful pace.
    public func paceText(speed: Double?) -> String {
        guard let speed, speed > 0.5 else { return "--:--" }
        return paceText(1000 / speed)
    }

    /// The value of a measure in watts, beats per minute or seconds per kilometer, without its unit.
    public func text(_ value: Double?, of measure: StepMeasure) -> String {
        switch measure {
        case .power: return powerText(value)
        case .heartRate: return WatchNumber.text(value)
        case .pace: return paceText(value)
        }
    }

    /// The unit next to a number of a measure.
    public func unitText(of measure: StepMeasure) -> String {
        switch measure {
        case .power: return shortPowerUnit
        case .heartRate: return "bpm"
        case .pace: return unit.paceSymbol
        }
    }

    /// A target with its unit, such as `285–300 W`, `140–150 bpm` or `4:00–4:20 /km`, or `nil` without a target.
    public func targetText(_ target: PreparedStepTarget) -> String? {
        guard let measure = target.measure, let range = targetRange(target) else { return nil }
        return "\(range) \(measure == .power ? powerUnit : unitText(of: measure))"
    }

    /// The largest minus the smallest shown number of `values`, or `nil` with fewer than two values. A table shows whole
    /// numbers and a pace in whole seconds, so the spread agrees with them.
    public func spread(of values: [Double?], measure: StepMeasure) -> Int? {
        let shown = values.compactMap { value -> Int? in
            guard let value else { return nil }
            switch measure {
            case .power: return power(value).flatMap(WatchNumber.whole)
            case .heartRate: return WatchNumber.whole(value)
            case .pace: return WatchNumber.whole(value * unit.meters / 1000)
            }
        }
        guard shown.count > 1, let least = shown.min(), let most = shown.max() else { return nil }
        return most - least
    }

    /// A target without its unit, for a table with the unit in its head, or `nil` without a target.
    public func targetRange(_ target: PreparedStepTarget) -> String? {
        guard let measure = target.measure, let bounds = target.bounds else { return nil }
        return "\(text(bounds.lowerBound, of: measure))\u{2013}\(text(bounds.upperBound, of: measure))"
    }

    /// The distance left in a step. A step stays in meters as on a track. From 1000 m, miles replace them.
    public func stepDistance(_ meters: Double) -> (value: String, unit: String) {
        guard unit == .mi, meters >= 1000 else { return (WatchNumber.text(meters), "m") }
        return (distanceText(meters), unit.symbol)
    }
}

/// The goal time of the half marathon mode: of the account, or set on the watch.
///
/// The runner can set another time on the watch. It holds until the goal of the account changes.
public struct RaceGoalChoice: Codable, Hashable, Sendable {
    /// The goal time of the account in seconds, or `nil` without a goal.
    public private(set) var accountSec: Double?
    private var chosenSec: Double?

    public init(chosenSec: Double? = nil) {
        self.chosenSec = chosenSec
    }

    /// The goal time in seconds, or `nil` when nobody set one.
    public var goalSec: Double? { chosenSec ?? accountSec }

    /// Takes the goal time of the account. A new value replaces the time that the runner set on the watch.
    public mutating func receive(accountSec next: Double?) {
        guard next != accountSec else { return }
        accountSec = next
        chosenSec = nil
    }

    /// Takes the time that the runner set on the watch.
    public mutating func choose(_ seconds: Double) {
        chosenSec = seconds
    }
}

/// Limits the refresh when the application comes to the front.
public struct RefreshGate: Hashable, Sendable {
    /// The shortest time between two refreshes in seconds.
    public static let interval = 30.0

    private var last: Double?

    public init() {}

    /// Returns `true` when a refresh can start at `time`. A run on the screen never gets a refresh.
    public mutating func opens(at time: Double, runOnScreen: Bool) -> Bool {
        guard !runOnScreen else { return false }
        if let last, time >= last, time - last < Self.interval { return false }
        last = time
        return true
    }
}

/// The hardware of the watch that the screens must know.
public enum WatchHardware {
    /// The screens of Apple Watch Ultra in points. The system does not tell an application if an Action button exists.
    private static let ultraScreens: Set<[Int]> = [[205, 251], [211, 257]]

    /// `true` for a screen size that only a watch with an Action button has.
    public static func hasActionButton(screenWidth: Double, screenHeight: Double) -> Bool {
        guard let width = WatchNumber.whole(screenWidth), let height = WatchNumber.whole(screenHeight) else { return false }
        return ultraScreens.contains([width, height])
    }
}
