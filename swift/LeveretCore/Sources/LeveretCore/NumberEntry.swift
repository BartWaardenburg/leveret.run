import Foundation

/// The limit of a new shoe that the runner types in the unit of the screen.
public enum ShoeLimitEntry: Equatable, Sendable {
    /// The field is empty: the shoe has no limit.
    case none
    case limit(km: Double)
    /// The text is not a number above zero and up to ``greatestKm``.
    case invalid

    /// The limit that a new shoe starts with.
    public static let defaultKm = 600.0
    /// The greatest limit that the phone sends. The contract asks for a finite number above zero.
    public static let greatestKm = 100_000.0

    /// The text of the default limit in `unit`.
    public static func defaultText(unit: DistanceUnitChoice) -> String {
        unit.number(km: defaultKm, digits: 0)
    }

    /// Reads `text`. The text of the default limit gives exactly the default, without the rounding of the unit.
    public init(text: String, unit: DistanceUnitChoice) {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { self = .none; return }
        guard trimmed != Self.defaultText(unit: unit) else { self = .limit(km: Self.defaultKm); return }
        guard let value = Double(trimmed), value.isFinite else { self = .invalid; return }
        let km = (unit.kilometers(from: value) * 10).rounded() / 10
        self = km > 0 && km <= Self.greatestKm ? .limit(km: km) : .invalid
    }

    /// The limit for the request, or `nil` for no limit.
    public var km: Double? {
        if case let .limit(km) = self { km } else { nil }
    }
}

/// The critical power that the runner types.
public enum ManualCpEntry {
    /// The greatest value that the phone sends. The contract asks for a finite number above zero.
    public static let greatestWatts = 9_999.0

    /// Returns the watts of `text`, or `nil` when the text is not a number above zero and up to ``greatestWatts``.
    public static func watts(_ text: String) -> Double? {
        Double(text).flatMap { $0 > 0 && $0 <= greatestWatts ? $0 : nil }
    }
}
