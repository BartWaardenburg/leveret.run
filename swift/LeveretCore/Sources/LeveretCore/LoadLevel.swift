import Foundation

/// The level of a training load in the runs list: 1 to 4 pips.
///
/// `packages/ui/src/geometry/effort.ts` has the same floors, so the web and the phone show the same level.
public enum LoadLevel: Int, CaseIterable, Sendable {
    case one = 1
    case two
    case three
    case four

    /// The lowest load of the level. One hour at critical power is a load of 100.
    public var floor: Double {
        switch self {
        case .one: 0
        case .two: 45
        case .three: 60
        case .four: 100
        }
    }

    /// The level of `load`, or `nil` for a load that is missing, negative or not finite.
    public init?(load: Double?) {
        guard let load, load.isFinite, let level = Self.allCases.last(where: { load >= $0.floor }) else { return nil }
        self = level
    }
}

extension LoadValue {
    /// The level of this load. An estimate has the level of its value.
    public var level: LoadLevel? { LoadLevel(load: value) }
}
